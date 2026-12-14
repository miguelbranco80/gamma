import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { setImmediate as turn } from "node:timers/promises";
import { join } from "node:path";
import {
  createManagedMachine, openTaskService, RecoveryOwnerError, RequestConflictError,
  type MachineDefinition, type MachineClientOptions,
} from "../src/index.ts";

interface Job { key: string; count: number }
type State = { tag: "Pending" | "Done" };
const machine: MachineDefinition<State, Job, State, Job> = {
  name: "Count", version: 1, terminalTags: new Set(["Done"]),
  extractContext: args => args,
  init(job, next) {
    return {
      entered: true, nextState: { tag: "Pending" }, emits: [], cancelledAttempts: [], timers: [],
      outboxCmds: [{ attemptId: next(), kind: "Counter.read", payload: job, readonly: true, timeoutMs: 60_000 }],
    };
  },
  step() {
    return {
      entered: true, nextState: { tag: "Done" }, emits: [], timers: [], outboxCmds: [], cancelledAttempts: [],
    };
  },
};

test("closing a service releases its lock, interrupts a stuck adapter and retains the claim", { timeout: 5000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "test.sqlite");
  const received: unknown[] = [];
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const task = {
    machine, key: "key" as const, inputs: { count: "natural" as const },
    views: { v1: (s: State) => s.tag === "Done" },
    create(opts: MachineClientOptions<{ hang: boolean }>) {
      return createManagedMachine(machine, opts, {
        execEmit() { assert.fail(); },
        async execSend(claim) {
          received.push(claim.payload);
          ready();
          if (opts.externals.hang) return new Promise<never>(() => {});
          return { tag: "Read" };
        },
      });
    },
  };
  const service = openTaskService(task, { db, externals: { hang: true } });
  t.after(() => service.close());
  assert.throws(() => openTaskService(task, { db, externals: { hang: false } }), RecoveryOwnerError);
  const client = service.for("test");
  assert.throws(() => client.submit("1", { count: -1 }), /Invalid request/);
  client.submit("1", { count: -0 });
  assert.throws(() => client.submit("1", { count: 2 }), RequestConflictError);
  service.start();
  await started;
  await service.close();

  const next = openTaskService(task, { db, externals: { hang: false } });
  t.after(() => next.close());
  const resumed = next.for("test").submit("1", { count: -0 });
  assert.equal(resumed.status("v1"), false);
  assert.equal(await next.step(), 1);
  assert.equal(resumed.status("v1"), true);
  assert.equal(await next.step(), 0);
  assert.deepEqual(received, Array(2).fill({ key: '["test","1"]', count: 0 }));
});

test("a service poll can deliver a timer during a local call without reclaiming the call", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1000 });
  const events: string[] = [];
  const timed: typeof machine = {
    ...machine,
    init(job, next, now, ctx) {
      return { ...machine.init(job, next, now, ctx), timers: [{ name: "Alarm", delayMs: 31_000 }] };
    },
    step(state, event, next, now, ctx) {
      events.push(event.kind);
      return machine.step(state, event, next, now, ctx);
    },
  };
  let calls = 0;
  let aborted = false;
  const task = {
    machine: timed, key: "key" as const, inputs: { count: "natural" as const },
    views: { v1: (s: State) => s.tag },
    create(opts: MachineClientOptions<{}>) {
      return createManagedMachine(timed, opts, {
        execEmit() { assert.fail(); },
        async execSend(_, ctx) {
          calls++;
          ctx.signal.addEventListener("abort", () => { aborted = true; });
          return new Promise<never>(() => {});
        },
      });
    },
  };
  const service = openTaskService(task, { db: ":memory:", externals: {}, pollMs: 1000 });
  const ticket = service.for("test").submit("alarm", { count: 0 });
  try {
    service.start();
    t.mock.timers.tick(30_000);
    assert.equal(ticket.status("v1"), "Pending");
    assert.equal(calls, 1);
    t.mock.timers.tick(1000);
    assert.equal(ticket.status("v1"), "Done");
    assert.deepEqual(events, ["Alarm"]);
    assert.equal(calls, 1);
  } finally { await service.close(); }
  assert.equal(aborted, true);
});

function failedScan(first: () => Promise<void>, errors: string[]) {
  let failOnce = true;
  const task = {
    machine, key: "key" as const, inputs: { count: "natural" as const },
    views: { v1: (s: State) => s.tag },
    create(opts: MachineClientOptions<{}>) {
      const c = createManagedMachine(machine, opts, {
        execEmit() { assert.fail(); },
        async execSend(claim) {
          if (claim.instanceId === '["scope","a"]') await first();
          return { tag: "Read" };
        },
      });
      const wake = c.store.deriveWake.bind(c.store);
      c.store.deriveWake = id => {
        if (failOnce && id === '["scope","b"]') {
          failOnce = false;
          throw Error("wake failed");
        }
        return wake(id);
      };
      return c;
    },
  };
  const service = openTaskService(task, { db: ":memory:", externals: {}, pollMs: 100,
    onError: err => errors.push((err as Error).message) });
  const submit = (id: string) => service.for("scope").submit(id, { count: 1 });
  return { service, a: submit("a"), b: submit("b"), c: submit("c") };
}

test("polling observes an earlier rejection and keeps driving later tickets after a wake error", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const errors: string[] = [];
  const { service, a, b, c } = failedScan(async () => { throw Error("read failed"); }, errors);
  try {
    service.start();
    await turn();
    assert.deepEqual(errors.sort(), ["read failed", "wake failed"]);
    assert.equal(a.status("v1"), "Pending");
    assert.equal(b.status("v1"), "Pending");
    assert.equal(c.status("v1"), "Done");
    t.mock.timers.tick(100);
    await turn();
    assert.equal(b.status("v1"), "Done");
  } finally { await service.close(); }
});

test("manual step waits for all started calls before reporting a wake failure", async () => {
  let finish!: () => void;
  const held = new Promise<void>(r => { finish = r; });
  const { service, a, b, c } = failedScan(() => held, []);
  let finished = false;
  const round = assert.rejects(service.step(), /wake failed/).then(() => { finished = true; });
  try {
    await turn();
    assert.equal(finished, false);
    assert.equal(a.status("v1"), "Pending");
    assert.equal(c.status("v1"), "Done");
    finish();
    await round;
    assert.equal(a.status("v1"), "Done");
    assert.equal(b.status("v1"), "Pending");
    assert.equal(await service.step(), 1);
    assert.equal(b.status("v1"), "Done");
  } finally { finish(); await round; await service.close(); }
});

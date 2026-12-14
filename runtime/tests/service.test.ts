import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

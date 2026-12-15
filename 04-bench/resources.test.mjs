// Durable presence can change at any decision. A direct handle and an
// optional handle can coexist. Neither should hide the other.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";

const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-lease-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, "lease.gamma");
  const run = (...args) => {
    const p = spawnSync(gamma, args, { encoding: "utf8", timeout: 60000 });
    assert.ifError(p.error);
    return p;
  };
  return {
    verify(code, expected) {
      writeFileSync(app, code);
      const cli = run("verify", app, "--json");
      assert.match(cli.stdout, /^\{/, cli.stderr);
      const report = JSON.parse(cli.stdout);
      assert.equal(report.status, expected, JSON.stringify(report.diagnostics));
      assert.equal(cli.status, expected === "bounded" ? 0 : 1);
      return report;
    },
    async machine() {
      const binding = join(dir, "lease.ts");
      const build = run("build", app, binding, "--runtime-import", import.meta.resolve("@gamma/runtime"));
      assert.equal(build.status, 0, build.stderr);
      return (await import(pathToFileURL(binding).href)).leaseMachine;
    },
    connect(bootId) {
      return new SqliteGammaStore({ dbPath: join(dir, "lease.sqlite"), bootId, nowMs: () => 100 });
    },
  };
}

const late = `module Lease
version 1
linear type LeaseHandle { owner: String }
external Pool { send release(owner: String, timeout: Duration) -> Done closes LeaseHandle | TimedOut | UncertainCrash }
event { Start }
states v1 { Idle Releasing { lease: LeaseHandle } terminal Closed }
machine Lease uses Pool {
  init() => enter Idle
  state Idle {
    on Start => {
      let h = LeaseHandle { owner: "a" }
      send Pool.release(h.owner, timeout: 1s)
      enter Releasing { lease: h }
    }
  }
  state Releasing(s) {
    ignore Start
    on Pool.release::Done => { close s.lease enter Closed }
    on Pool.release::{TimedOut | UncertainCrash} => { send Pool.release(s.lease.owner, timeout: 1s) stay Releasing(s) }
  }
}
contract { invariant no_lease: always (!linear_live) }`;

test("a lease acquired after initialization survives a restart until the authorized reply", async t => {
  const { verify, connect, machine } = project(t);
  const bad = verify(late, "counterexample");
  assert.equal(bad.claims[0].status, "violated");
  assert.deepEqual(bad.trace.map(s => [s.event, s.state]), [["init", "Idle"], ["Start", "Releasing"]]);
  const m = await machine();
  const one = connect("one");
  try {
    one.createInstance(m, "job", {});
    assert.equal(one.dispatchEvent(m, "job", { kind: "Start" }).accepted, true);
  } finally { one.close(); }
  const two = connect("two");
  t.after(() => two.close());
  for (const tag of ["TimedOut", "Done"]) {
    const saved = two.getState("job").state;
    assert.equal(saved.tag, "Releasing");
    assert.equal(saved.value.lease.owner, "a");
    const [row] = two.claimPendingOutbox("job", 100);
    assert.equal(row.kind, "Pool.release");
    assert.equal(two.dispatchEvent(m, "job", {
      kind: "Pool.release::" + tag, attemptId: row.attemptId, claimGen: row.claimGen,
    }).accepted, true);
  }
  assert.equal(two.getState("job").state.tag, "Closed");

  const good = late.replace("no_lease: always (!linear_live)", `keep: always (in Releasing ==> linear_live)
    invariant only: always (linear_live ==> in Releasing)
    witness done: is_terminal && !linear_live`);
  assert.equal(verify(good, "bounded").witnesses[0].trace.at(-1).state, "Closed");
});

test("inline construction, optional neighbors and replacement preserve the right resource", t => {
  const { verify } = project(t);
  const direct = `module Loan
version 1
linear type Job { id: String }
external API { send close_job(id: String, timeout: Duration) -> Ok closes Job | TimedOut | UncertainCrash }
states v1 { Active { job: Job } }
machine Loan uses API {
  init() => { send API.close_job("one", timeout: 1s) enter Active { job: Job { id: "one" } } }
  state Active(s) {
    on API.close_job::Ok => {
      close s.job
      send API.close_job("two", timeout: 1s)
      stay Active { job: Job { id: "two" } }
    }
    on API.close_job::{TimedOut | UncertainCrash} => {
      send API.close_job(s.job.id, timeout: 1s)
      stay Active(s)
    }
  }
}
contract { invariant keep: always linear_live witness next: seen(API.close_job::Ok) && linear_live }`;
  verify(direct, "bounded");
  const helper = direct
    .replace("external API", "fn acquire(id: String) -> Job { Job { id: id } }\nexternal API")
    .replace('Job { id: "one" }', 'acquire("one")')
    .replace('Job { id: "two" }', 'acquire("two")');
  verify(helper, "bounded");
  // An optional slot in a different state used to turn off the direct bit.
  const mixed = late.replace("Idle Releasing", "Idle { extra: Option<LeaseHandle> } Releasing")
    .replace("enter Idle", "enter Idle { extra: None }")
    .replace("state Idle {", "state Idle(s) {")
    .replace("Start => {", "Start => match s.extra { Some(h) => stay Idle { extra: Some(h) } None => {")
    .replace("lease: h }", "lease: h } }")
    .replace("no_lease: always (!linear_live)", "held: always (in Releasing ==> linear_live) witness held_once: linear_live");
  const proof = verify(mixed, "bounded");
  assert.equal(proof.witnesses[0].trace.at(-1).state, "Releasing");
});

test("a hidden conditional handle blocks the projection", async t => {
  const { verify, machine } = project(t);
  const nested = `module Lease
version 1
linear type Ticket { id: String }
type Packet { maybe: Option<Ticket> }
event { Ping }
states v1 { Open(Packet) }
machine Lease {
  init() => enter Open(Packet { maybe: Some(Ticket { id: "a" }) })
  state Open(p) { on Ping => stay Open(p) }
}
contract { invariant empty: always !linear_live }`;
  const report = verify(nested, "unverified");
  assert.equal(report.diagnostics[0].code, "E0820");
  assert.ok(await machine());
  const certain = nested.replaceAll("Option<Ticket>", "Ticket").replace('Some(Ticket { id: "a" })', 'Ticket { id: "a" }');
  verify(certain, "counterexample");
});

// Leave the application source free of keys, policies and test emits.
// Add a separate ordinary emit only for the independent SQLite observation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { releaseWitnesses } from "../../compiler/bin/model/release-witness.mjs";
import { regressions } from "../../compiler/bin/model/regressions.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { stripped, invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const archive = `module Archive
version 1
type Ref = String
linear type Job { label: Ref }
fn encode(x: Ref) -> Ref {
  let inner = "v1/" + x + "#"
  "job:" + inner + "!"
}
external Jobs {
  send readonly clear(subject: Ref, timeout: Duration) -> Drained closes Job | TimedOut
}
states v1 { Active(Job) terminal Done }
machine Archive(id: Ref, other: Ref, choose: Bool) uses Jobs {
  init() => {
    let job = Job { label: encode(id) }
    send Jobs.clear(id, timeout: 1s)
    enter Active(job)
  }
  state Active(h) {
    on Jobs.clear::TimedOut => {
      send Jobs.clear(id, timeout: 1s)
      stay Active(h)
    }
    on Jobs.clear::Drained => { close h enter Done }
  }
}`;

function study(t, source, expected = "analyzed") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-close-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "example.gamma");
  writeFileSync(file, source);
  if (source.includes('use "./approval.gamma"')) {
    writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  }
  const report = JSON.parse(invoke(dir, gamma, ["verify", file, "--automatic", "--json"]).stdout);
  assert.equal(report.status, expected, JSON.stringify(report.diagnostics));
  return { file, report, release: report.requestSources?.releases[0] };
}

async function observe(file, source, retry, alterStore = false) {
  writeFileSync(file, source.replace("external Jobs {", "external Jobs { emit seen(label: String)")
    .replace("close h", "emit Jobs.seen(h.label) close h"));
  const { bindings: { archiveMachine: machine } } = await compile(gamma, file);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  try {
    store.createInstance(machine, "one", { id: "A", other: "B", choose: true });
    const reply = tag => {
      const [claim] = store.claimPendingOutbox("one", 0, machine.protocol.command);
      const { attemptId, claimGen } = claim;
      const step = store.dispatchEvent(machine, "one", { kind: "Jobs.clear::" + tag, attemptId, claimGen });
      assert.ok(step.accepted && !step.duplicate);
      return [claim.payload.subject, step.emits[0]?.payload.label];
    };
    if (retry) reply("TimedOut");
    if (alterStore) store.db.prepare("UPDATE envelopes SET state_json = json_set(state_json, '$.value.label', ?)").run("replaced");
    return reply("Drained");
  } finally { store.close(); }
}

test("a fixed prefix and suffix work in both directions and across retries", async t => {
  const reverse = archive.replace("label: encode(id)", "label: id").replaceAll("clear(id,", "clear(encode(id),");
  for (const [source, wrapped, expected] of [
    [archive, "handle", ["A", "job:v1/A#!"]], [reverse, "request", ["job:v1/A#!", "A"]],
  ]) {
    const { file, release } = study(t, source);
    assert.deepEqual(release.links, []);
    assert.deepEqual(release.derived, [{ field: "label", argument: "subject", wrapped, prefix: "job:v1/", suffix: "#!" }]);
    assert.deepEqual(release.risks, []);
    assert.deepEqual(await observe(file, source, false), expected);
    assert.deepEqual(await observe(file, source, true), expected);
    const keyed = study(t, source.replace("closes Job", "closes Job(label: subject)"), "invalid");
    assert.ok(keyed.report.diagnostics.some(d => d.code === "E0211"));
  }
});

test("the inferred equation describes a fresh program, with no protection against a rewritten store", async t => {
  const { file, release } = study(t, archive);
  assert.equal(release.derived.length, 1);
  assert.deepEqual(await observe(file, archive, false, true), ["A", "replaced"]);
});

test("a matching first send cannot excuse a changed retry, body, wrapper or close", async t => {
  const retry = archive.replace("clear(id, timeout: 1s)\n      stay", "clear(other, timeout: 1s)\n      stay");
  const branch = archive.replace("close h enter Done", `if choose { close h enter Done }
      else { let k = Job { label: "else:" + id } close k send Jobs.clear(id, timeout: 1s) stay Active(h) }`);
  for (const source of [
    retry, branch, archive.replace("label: encode(id)", "label: encode(other)"),
    archive.replace("label: encode(id)", "label: encode(id) + other"),
    archive.replace("label: encode(id)", "label: if choose { encode(id) } else { encode(other) }"),
    archive.replaceAll("clear(id,", 'clear("order:" + id,'),
  ]) {
    const { file, release } = study(t, source);
    assert.deepEqual(release.links, []);
    assert.deepEqual(release.derived, []);
    if (source === retry) {
      assert.deepEqual(await observe(file, source, false), ["A", "job:v1/A#!"]);
      assert.deepEqual(await observe(file, source, true), ["B", "job:v1/A#!"]);
    }
  }
});

test("retrying with the initial ID preserves the link, while a new arrival can have another ID", t => {
  const direct = study(t, archive.replace("label: encode(id)", "label: id"));
  assert.deepEqual(direct.release.links, [{ field: "label", argument: "subject", guarded: false }]);
  const repeated = archive.replace("states v1 {", "event { Begin(String) } states v1 { Idle")
    .replace("init() => {", "init() => enter Idle state Idle { on Begin(key) => {")
    .replace("label: encode(id)", "label: encode(key)").replace("clear(id,", "clear(key,")
    .replace("state Active(h) {", "} state Active(h) { on Begin(key) => { send Jobs.clear(key, timeout: 1s) stay Active(h) }")
    .replace(/on Jobs\.clear::TimedOut => \{[^}]+\}/, "ignore Jobs.clear::TimedOut");
  const { report, release } = study(t, repeated, "unverified");
  assert.ok(report.diagnostics.some(d => d.code === "E0804"));
  assert.deepEqual(release.links, []);
  assert.deepEqual(release.derived, []);
});

test("all six payout releases preserve the payment ID, and changing the suffix changes that fact", t => {
  const source = stripped("04-bench/exp2-payout/payout.gamma");
  const { report } = study(t, source);
  const releases = report.requestSources.releases;
  assert.equal(releases.length, 6);
  for (const r of releases) {
    const suffix = r.reply.includes("budget") ? ":budget" : ":compliance";
    assert.deepEqual(r.derived, [{ field: "check_id", argument: "req", wrapped: "handle", prefix: "", suffix }]);
    assert.equal(r.links.length, Number(r.reply.includes("cancel_")));
  }
  const changed = study(t, source.replace('req + ":budget"', 'req + ":compliance"'));
  const alerts = regressions(report, changed.report).filter(x => x.kind === "job-id");
  assert.deepEqual(alerts.map(a => a.subject), ["Checks.cancel_budget::Drained", "Checks.run_budget::Fail", "Checks.run_budget::Pass"]);
  for (const a of alerts) assert.match(a.text, /request\.req .*:budget.*request\.req .*:compliance/);
  assert.ok(!regressions(report, report).some(x => x.kind === "job-id"));
});

async function confirm(file, source, examples) {
  const owner = source.includes("owner: Ref");
  writeFileSync(file, source.replace("external Jobs {", "external Jobs { emit seen(label: String" + (owner ? ", owner: String)" : ")"))
    .replace("close h", (owner ? "emit Jobs.seen(h.label, h.owner)" : "emit Jobs.seen(h.label)") + " close h"));
  const { bindings: { archiveMachine: machine } } = await compile(gamma, file);
  for (const w of examples) {
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "oracle", nowMs: () => 0 });
    try {
      db.createInstance(machine, "x", w.trace[0].init);
      let request, handle;
      for (const { event } of w.trace.slice(1)) {
        const [claim] = db.claimPendingOutbox("x", 0, machine.protocol.command);
        assert.equal(event.attemptId, claim.attemptId);
        const step = db.dispatchEvent(machine, "x", event);
        assert.ok(step.accepted && !step.duplicate);
        request = claim.payload;
        handle = step.emits[0]?.payload;
      }
      assert.ok(handle);
      if (w.field) {
        assert.equal(w.issued, request[w.argument]);
        assert.equal(w.closed, handle[w.field]);
      } else {
        assert.deepEqual(w.request, request);
        assert.deepEqual(w.handle, handle);
      }
    } finally { db.close(); }
  }
}

test("two crossed direct links cannot hide a same-name swap", async t => {
  const source = archive.replace("Job { label: Ref }", "Job { label: Ref, owner: Ref }")
    .replace("clear(subject: Ref,", "clear(label: Ref, owner: Ref,")
    .replace("label: encode(id)", "label: id, owner: other")
    .replaceAll("clear(id,", "clear(other, id,");
  const { file, report, release } = study(t, source);
  assert.deepEqual(release.links.map(l => [l.field, l.argument]), [["label", "owner"], ["owner", "label"]]);
  const result = await releaseWitnesses(gamma, file, report);
  assert.deepEqual(result.observations, []);
  assert.deepEqual(result.witnesses.map(w => [w.field, w.argument]), [["label", "label"], ["owner", "owner"]]);
  for (const w of result.witnesses) assert.notEqual(w.issued, w.closed);
  await confirm(file, source, result.witnesses);
});

const fieldless = archive.replace("clear(subject: Ref,", "clear(").replaceAll("clear(id,", "clear(");
const opaque = archive.replace("label: encode(id)", "label: if choose { id } else { other }");
const changedRetry = archive.replace("clear(id, timeout: 1s)\n      stay", "clear(other, timeout: 1s)\n      stay");

test("whole values can vary independently even without a credible field comparison", async t => {
  const ambiguous = archive.replace("clear(subject: Ref,", "clear(subject: Ref, group: String,")
    .replaceAll("clear(id,", 'clear(id, "team",').replace("label: encode(id)", "label: encode(other)");
  for (const [source, held] of [[fieldless, "request"], [opaque, "request"], [changedRetry, "handle"], [ambiguous, "handle"]]) {
    const { file, report, release } = study(t, source);
    assert.deepEqual([release.links, release.derived, release.risks], [[], [], []]);
    const result = await releaseWitnesses(gamma, file, report);
    assert.equal(result.status, "sampled", JSON.stringify(result));
    assert.deepEqual(result.witnesses, []);
    const [one] = result.observations;
    assert.equal(one.contrast?.fixed, held, JSON.stringify(result));
    const two = one.contrast.other;
    const changed = held === "handle" ? "request" : "handle";
    assert.deepEqual(one[held], two[held]);
    assert.notDeepEqual(one[changed], two[changed]);
    assert.equal(one.closeLine, two.closeLine);
    assert.equal(one.closeOrdinal, two.closeOrdinal);
    if (source === changedRetry) assert.deepEqual([one.attemptId, two.attemptId], [1, 2]);
    if (source === fieldless) assert.deepEqual(one.request, {});
    await confirm(file, source, [one, two]);
  }
});

test("a lone observation is no equation, and a rejected delivery gives no observation", async t => {
  const stable = study(t, archive.replace("label: encode(id)", "label: encode(id) + id"));
  const result = await releaseWitnesses(gamma, stable.file, stable.report);
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].contrast, undefined);
  assert.deepEqual([stable.release.links, stable.release.derived, result.witnesses], [[], [], []]);
  const blocked = study(t, opaque + "\ncontract { enforce deny on Jobs.clear::Drained(n) => n != n }");
  const rejected = await releaseWitnesses(gamma, blocked.file, blocked.report);
  assert.deepEqual(rejected.observations, []);
  assert.equal(rejected.status, "uncovered");
  assert.match(rejected.uncovered[0].reason, /guard rejected/);
});

test("ordinary review reports both sides of the observed contrast", t => {
  const { file } = study(t, fieldless);
  const review = invoke(process.cwd(), gamma, ["review", file]);
  assert.match(review.stdout, /has no established field pairing[\s\S]*SQLite attempt 1 sent \{\}[\s\S]*Same request body, different closed value/);
});

test("the observer must leave the second SQLite history unchanged too", async t => {
  const { file, report } = study(t, fieldless);
  const dispatch = SqliteGammaStore.prototype.dispatchEvent;
  let count = 0;
  t.mock.method(SqliteGammaStore.prototype, "dispatchEvent", function(machine, ...args) {
    const result = dispatch.call(this, machine, ...args);
    if (machine.step.toString().includes("$releases.push") && ++count === 2) {
      this.db.exec("UPDATE envelopes SET next_attempt_id = next_attempt_id + 1");
    }
    return result;
  });
  const result = await releaseWitnesses(gamma, file, report);
  assert.equal(result.status, "uncovered");
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].contrast, undefined);
  assert.match(result.uncovered[0].reason, /observer changed/);
});

test("an unobserved branch cannot borrow another unpaired close on the same line", async t => {
  const source = fieldless.replace("close h enter Done", "if choose != choose { close h enter Done } else { close h enter Done }");
  const { file, report } = study(t, source);
  const result = await releaseWitnesses(gamma, file, report);
  assert.equal(result.status, "uncovered");
  assert.equal(result.observations.length, 1);
  assert.equal(result.uncovered[0].closeOrdinal, 1);
  assert.equal(result.observations[0].closeOrdinal, 2);
  assert.equal(result.observations[0].contrast.other.closeOrdinal, 2);
});

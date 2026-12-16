// Leave the application source free of keys, policies and test emits.
// Add a separate ordinary emit only for the independent SQLite observation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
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

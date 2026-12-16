// The verifier sees no declared key or test emit. A second compilation
// records the actual closing label, independently of the inference pass.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { releaseWitnesses } from "../../compiler/bin/model/release-witness.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const baseline = process.env.GAMMA_RELEASE_BASELINE && resolve(process.env.GAMMA_RELEASE_BASELINE);
const keep = "stay Pending(s)";
const set = value => `stay Pending { job: s.job, ref_id: ${value} }`;
const updates = {
  same: set("s.ref_id"),
  stable: set("first"),
  shadow: `{ let first = s.ref_id ${set("first")} }`,
  overwrite: set("name"),
  shadowOther: `{ let first = name ${set("first")} }`,
  rebind: `{ let ref_id = other ${set("ref_id")} }`,
  predicate: `if name == s.ref_id { ${set("name")} } else { ${keep} }`,
  inverted: `if name != s.ref_id { ${set("name")} } else { ${keep} }`,
  elseMatch: `if s.ref_id != name { ${keep} } else { ${set("name")} }`,
  elseBad: `if s.ref_id == name { ${keep} } else { ${set("name")} }`,
  shadowGuard: `if name == s.ref_id { let name = other ${set("name")} } else { ${keep} }`,
  selected: set("if name == first { first } else { name }"),
};

function source({ derived, local, edit, issue }) {
  const initial = derived ? '"job/" + first' : "first";
  const again = issue === "saved" ? "s.ref_id" : "second";
  const renew = issue === "retry" ? keep : `{ send Pool.remove(${again}, timeout: 1s) ${keep} }`;
  return `module Route
version 1
linear type Job { label: String }
external Pool {
  send readonly remove(subject: String, timeout: Duration) -> Removed closes Job | TimedOut
  send readonly lookup(timeout: Duration) -> Value(String) | TimedOut
}
event { Overwrite(String), Renew(String) }
states v1 { Pending { job: Job, ref_id: String } terminal Done }
machine Route(first: String, other: String) uses Pool {
  init() => {
    let j = Job { label: ${initial} }
    send Pool.remove(first, timeout: 1s)
    send Pool.lookup(timeout: 1s)
    enter Pending { job: j, ref_id: first }
  }
  state Pending(s) {
    on Overwrite(name) => ${local ? updates[edit] : keep}
    on Renew(second) => ${renew}
    on Pool.lookup::Value(name) => ${local ? keep : updates[edit]}
    on Pool.lookup::TimedOut => stay Pending(s)
    on Pool.remove::TimedOut => {
      send Pool.remove(s.ref_id, timeout: 1s)
      stay Pending(s)
    }
    on Pool.remove::Removed => { close s.job enter Done }
  }
}`;
}

function settlesAnother(machine, { derived, local, issue }, name, order) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "oracle", nowMs: () => 0 });
  try {
    store.createInstance(machine, "id", { first: "A", other: "B" });
    const dispatch = event => {
      const step = store.dispatchEvent(machine, "id", event);
      assert.ok(step.accepted && !step.duplicate);
      return step;
    };
    const claim = () => store.claimPendingOutbox("id", 0, machine.protocol.command);
    const [command, lookup] = claim();
    const reply = ({ kind, attemptId, claimGen }, tag, payload) =>
      dispatch({ kind: kind + "::" + tag, attemptId, claimGen, ...(payload === undefined ? {} : { payload }) });
    const update = value => local ? dispatch({ kind: "Overwrite", payload: value }) : reply(lookup, "Value", value);
    if (order !== "after") update(name);
    if (order === "twice") update(name === "A" ? "B" : "A");
    if (issue === "retry") reply(command, "TimedOut");
    else dispatch({ kind: "Renew", payload: name });
    const [next] = claim();
    if (order === "after") update(name);
    const step = reply(next, "Removed");
    assert.equal(step.emits[0].payload.label, derived ? "job/A" : "A");
    return next.payload.subject !== "A";
  } finally { store.close(); }
}

// Replay the review's inputs against the separate emitted observation.
function checkSample(machine, sample) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "check", nowMs: () => 0 });
  try {
    db.createInstance(machine, "x", sample.trace[0].init);
    const claims = new Map();
    let last;
    for (const { event } of sample.trace.slice(1)) {
      for (const c of db.claimPendingOutbox("x", 0, machine.protocol.command)) claims.set(c.attemptId, c);
      last = db.dispatchEvent(machine, "x", event);
      assert.ok(last.accepted && !last.duplicate);
    }
    const body = claims.get(sample.attemptId).payload, value = last.emits[0].payload;
    if (sample.field) {
      assert.equal(body.subject, sample.issued);
      assert.equal(value.label, sample.closed);
      assert.notEqual(body.subject, value.label);
    } else {
      assert.deepEqual(body, sample.request);
      assert.deepEqual(value, sample.handle);
    }
  } finally { db.close(); }
}

test("a later lookup or input can overwrite the subject used by the next request", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-pending-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "route.gamma");
  const counts = { programs: 0, releases: 0, direct: 0, derived: 0, different: 0, witnesses: 0, contrasts: 0 };
  const previous = { direct: 0, derived: 0, disagreedWithSample: 0 };
  const inspect = bin => JSON.parse(invoke(dir, bin, ["verify", file, "--automatic", "--json"]).stdout);
  for (const derived of [false, true]) for (const local of [false, true]) {
    for (const edit of Object.keys(updates)) for (const issue of ["retry", "saved", "arrival"]) {
      const variant = { derived, local, edit, issue };
      const text = source(variant);
      writeFileSync(file, text);
      const report = inspect(gamma);
      const prior = baseline && inspect(baseline).requestSources.releases[0];
      if (issue !== "retry") assert.ok(report.diagnostics.some(d => d.code === "E0804"));
      const [release] = report.requestSources.releases;
      const result = await releaseWitnesses(gamma, file, report);
      writeFileSync(file, text.replace("external Pool {", "external Pool { emit closed(label: String)")
        .replace("close s.job", "emit Pool.closed(s.job.label) close s.job"));
      const machine = (await compile(gamma, file)).bindings.routeMachine;
      let different = false;
      for (const name of ["A", "B"]) for (const order of local ? ["before", "after", "twice"] : ["before", "after"]) {
        if (settlesAnother(machine, variant, name, order)) different = true;
        counts.releases++;
      }
      const detail = JSON.stringify({ variant, release });
      if (prior) {
        previous.direct += prior.links.length;
        previous.derived += prior.derived?.length ?? 0;
        if (different && (prior.links.length || prior.derived?.length)) previous.disagreedWithSample++;
      }
      assert.equal(release.links.length, Number(!different && !derived), detail);
      assert.equal(release.derived.length, Number(!different && derived), detail);
      if (release.derived.length) assert.deepEqual(release.derived[0],
        { field: "label", argument: "subject", wrapped: "handle", prefix: "job/", suffix: "" });
      if (!different) assert.equal(result.status, "not-applicable", detail);
      else if (derived) {
        const [one] = result.observations;
        assert.equal(one?.contrast?.fixed, "handle", detail);
        assert.deepEqual(one.handle, one.contrast.other.handle);
        assert.notDeepEqual(one.request, one.contrast.other.request);
        checkSample(machine, one);
        checkSample(machine, one.contrast.other);
        counts.contrasts++;
      } else {
        assert.equal(result.witnesses.length, 1, detail);
        checkSample(machine, result.witnesses[0]);
        counts.witnesses++;
      }
      counts.programs++;
      counts.different += Number(different);
      counts.direct += release.links.length;
      counts.derived += release.derived.length;
    }
  }
  if (baseline) t.diagnostic(JSON.stringify({ previous }));
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, { programs: 144, releases: 720, direct: 20, derived: 20,
    different: 104, witnesses: 52, contrasts: 52 });
});

// The source reads one field twice. Only the two consistent combinations
// are possible. A different field can change the result with the same tags.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { project } from "../verify-program.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const event = "Door.check::Answer";
const source = `module Access
version 1
type Decision { allow_entry: Bool, logged: Bool }
external Door { send readonly check(timeout: Duration) -> Answer(Decision) | TimedOut }
states v1 { Waiting terminal Allowed terminal Refused }
machine Access uses Door {
  init() => { send Door.check(timeout: 3s) enter Waiting }
  state Waiting {
    on Door.check::Answer(r) => {
      let flags = r
      let allowed = flags.allow_entry
      if allowed {
        if !r.allow_entry { stay Waiting } else { enter Allowed }
      } else { enter Refused }
    }
    on Door.check::TimedOut => enter Refused
  }
}
view v1 -> String { Waiting => "wait" Allowed => "yes" Refused => "no" }`;
const swapped = source.replaceAll(".allow_entry", ".logged");
const stuck = source.replace("!r.allow_entry", "r.allow_entry");

function fixture(t, program = source, expected = "analyzed") {
  const { dir, verify } = project(t);
  const file = join(dir, "door.gamma"), out = join(dir, "graph");
  writeFileSync(file, program);
  const p = invoke(dir, gamma, ["verify", file, "--automatic", "--json", "--out", out]);
  const report = JSON.parse(p.stdout);
  assert.equal(report.status, expected, p.stderr + p.stdout.slice(0, 1100));
  assert.equal(p.status, expected === "analyzed" ? 0 : 1);
  return { report, file, out, verify, async probe(candidate = program) {
    writeFileSync(file, candidate);
    return crosscheck(gamma, file, out);
  } };
}

test("eliminate only the impossible stall, replay the real one with the concrete input bit", async t => {
  const ordinary = fixture(t);
  assert.deepEqual(ordinary.report.inputCoverage.openGuards, []);
  assert.deepEqual(ordinary.report.projection.replyInputs, { [event]: "allow_entry" });
  assert.deepEqual(ordinary.report.projection.replyFlags, {});
  assert.deepEqual(ordinary.report.projection.savedBooleans, {});
  assert.equal((await ordinary.probe()).status, "sampled");
  const wrong = fixture(t, stuck, "counterexample");
  assert.equal(wrong.report.diagnostics[0].code, "E0807");
  assert.match(wrong.report.diagnostics[0].message, /Deadlock/);
  assert.deepEqual(wrong.report.trace.at(-1).replyFlag, { field: "allow_entry", value: true });
  for (const [example, target] of [[ordinary, "Allowed"], [wrong, "Waiting"], [fixture(t, swapped), "Refused"]]) {
    const { bindings: { accessMachine: m } } = await compile(gamma, example.file);
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "run", nowMs: () => 0 });
    t.after(() => db.close());
    db.createInstance(m, "x", {});
    const [claim] = db.claimPendingOutbox("x", 0, m.protocol.command);
    const { attemptId, claimGen } = claim;
    db.dispatchEvent(m, "x", { kind: event, attemptId, claimGen, payload: { allowEntry: true, logged: false } });
    assert.equal(db.getState("x").state.tag, target);
    assert.deepEqual(db.claimPendingOutbox("x", 0, m.protocol.command), []);
  }
});

test("swapping the input in the application or only the exported relation changes a replayed step", async t => {
  const { report, out, probe } = fixture(t);
  const changed = fixture(t, swapped);
  assert.equal(changed.report.distinctStates, report.distinctStates);
  assert.equal(changed.report.inputCoverage.edges, report.inputCoverage.edges);
  assert.deepEqual(changed.report.projection.replyInputs, { [event]: "logged" });
  const result = await probe(swapped);
  assert.equal(result.status, "disagreement", JSON.stringify(result).slice(0, 650));
  assert.equal(result.disagreement.replayed, true);
  const fields = result.disagreement.trace.at(-1).event.payload;
  assert.notEqual(fields.allowEntry, fields.logged);
  const tla = join(out, "Access.tla");
  const text = readFileSync(tla, "utf8");
  writeFileSync(tla, text.replaceAll("Reply input allow_entry", "Reply input logged"));
  assert.equal((await probe()).status, "unverified");
  report.projection.replyInputs[event] = "logged";
  writeFileSync(join(out, "report.json"), JSON.stringify(report));
  assert.equal((await probe()).status, "disagreement");
});

test("a saved input retains priority over another field read immediately", async t => {
  const code = source.replace("Waiting terminal", "Waiting Saved(Bool) terminal")
    .replace('Waiting => "wait"', 'Saved(b) => "wait" Waiting => "wait"')
    .replace("if allowed {", "if r.logged {")
    .replace("if !r.allow_entry { stay Waiting } else { enter Allowed }", "enter Saved(allowed)")
    .replace("states v1", "event { Finish }\nstates v1")
    .replace("state Waiting {", "state Saved(b) { on Finish => if b { enter Allowed } else { enter Refused } }\n  state Waiting {\n    ignore Finish");
  const { report, probe } = fixture(t, code);
  assert.deepEqual(report.projection.replyInputs, { [event]: "allow_entry" });
  assert.ok(report.inputCoverage.openGuards.some(g => g.source.includes("r.logged")));
  assert.equal((await probe()).status, "sampled");
});

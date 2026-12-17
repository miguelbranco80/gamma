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
import { invoke, stripped } from "./bare.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { decisionLines, replyDecisions } from "../../compiler/bin/model/reply-decisions.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { spawnSync } from "node:child_process";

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
  const checked = await ordinary.probe();
  assert.equal(checked.status, "sampled");
  assert.match(decisionLines(checked,true)[0],/allow_entry=false → Refused, allow_entry=true → Allowed/);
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

test("a saved input and an immediate guard share one reply", async t => {
  const code = source.replace("Waiting terminal", "Waiting Saved(Bool) terminal")
    .replace('Waiting => "wait"', 'Saved(b) => "wait" Waiting => "wait"')
    .replace("if allowed {", "if r.logged {")
    .replace("if !r.allow_entry { stay Waiting } else { enter Allowed }", "enter Saved(allowed)")
    .replace("states v1", "event { Finish }\nstates v1")
    .replace("state Waiting {", "state Saved(b) { on Finish => if b { enter Allowed } else { enter Refused } }\n  state Waiting {\n    ignore Finish");
  const { report, probe } = fixture(t, code);
  assert.deepEqual(report.projection.replyInputs, { [event]: ["allow_entry", "logged"] });
  assert.deepEqual(report.inputCoverage.openGuards, []);
  const result = await probe();
  assert.equal(result.status,"sampled");
  assert.equal(result.replyDecisions,undefined);
  assert.equal((await probe(code.replace("if r.logged", "if !r.logged"))).status, "disagreement");
});

const scalar = `module Signal
version 1
external Switch { send readonly read(timeout: Duration) -> Ready(Bool) | TimedOut }
event { Finish }
states v1 { Waiting Review(Bool) terminal Yes terminal No }
machine Signal uses Switch {
  init() => { send Switch.read(timeout: 1s) enter Waiting }
  state Waiting {
    defer Finish
    on Switch.read::Ready(ready) => {
      let flag = ready
      enter Review(flag)
    }
    on Switch.read::TimedOut => enter No
  }
  state Review(known) {
    on Finish => if known { enter Yes } else { enter No }
  }
}
view v1 -> String { Waiting => "wait" Review(b) => "wait" Yes => "yes" No => "no" }`;
const record = scalar.replace("external Switch", "type Answer { value: Bool }\nexternal Switch")
  .replace("Ready(Bool)", "Ready(Answer)").replace("flag = ready", "flag = ready.value");
const ready = "Switch.read::Ready";
const policy = `contract {
  invariant answered: always (view(v1) == "yes" ==> seen(Switch.read::Ready))
  witness approved: view(v1) == "yes"
  witness refused: view(v1) == "no" && seen(Switch.read::Ready)
}`;

test("a naked Boolean and a field named value keep distinct input identities through early replay", async t => {
  for (const [text, field] of [[scalar, "<payload>"], [record, "value"]]) {
    const { report, file, probe, verify } = fixture(t, text);
    assert.deepEqual(report.projection.replyInputs, { [ready]: field });
    assert.deepEqual(report.projection.replyFlags, {});
    assert.deepEqual(report.inputCoverage.openGuards, []);
    const checked = await probe();
    assert.equal(checked.status, "sampled", checked.error);
    const owner = verify(text, policy, "bounded").report;
    assert.equal(owner.policyPreservation.status, "preserved");
    for (const { name, trace } of owner.witnesses) {
      const value = name === "Reach_approved";
      const answer = trace.find(s => s.event === ready);
      assert.deepEqual(answer.replyFlag, { field, value });
      assert.deepEqual(answer.savedBooleans, { value });
    }
    const { bindings: { signalMachine: m } } = await compile(gamma, file);
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "run", nowMs: () => 0 });
    t.after(() => db.close());
    for (const value of [true, false]) for (const early of [true, false]) {
      const id = String(value) + String(early);
      db.createInstance(m, id, {});
      const [request] = db.claimPendingOutbox(id, 0, m.protocol.command);
      if (early) assert.ok(db.dispatchEvent(m, id, { kind: "Finish" }).deferred);
      const { attemptId, claimGen } = request;
      db.dispatchEvent(m, id, { kind: ready, attemptId, claimGen, payload: text === scalar ? value : { value } });
      if (!early) db.dispatchEvent(m, id, { kind: "Finish" });
      assert.equal(db.getState(id).state.tag, value ? "Yes" : "No");
    }
    const reversed = await probe(text.replace("flag = ready", "flag = !ready"));
    assert.equal(reversed.status, "disagreement");
    assert.equal(reversed.disagreement.replayed, true);
    // Identical branch sets and stored results cannot justify changing
    // a scalar API to a record API or the reverse.
    assert.equal((await probe(text === scalar ? record : scalar)).status, "disagreement");
  }
});

test("scalar results support direct guards and cannot impersonate a public record field", async t => {
  const immediate = scalar.replace("enter Review(flag)", "if flag { enter Review(true) } else { enter Review(false) }");
  const { report, verify, probe } = fixture(t, immediate);
  assert.deepEqual(report.projection.replyInputs, { [ready]: "<payload>" });
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.equal((await probe()).status, "sampled");
  const invalid = "contract { witness bad: seen(Switch.read::Ready where value == true) }";
  const failure = verify(immediate, invalid, "invalid").report;
  assert.equal(failure.diagnostics[0].code, "E0711");
  assert.equal(verify(record, invalid, "bounded").report.policyPreservation.status, "preserved");
});

test("a scalar false that leads to a genuine stop replays as false", t => {
  const program = scalar.replace("Review(Bool) terminal", "Review(Bool) Stopped terminal")
    .replace("state Review(known)", "state Stopped { ignore Finish }\n  state Review(known)")
    .replace("else { enter No }", "else { enter Stopped }")
    .replace('Waiting => "wait"', 'Stopped => "wait" Waiting => "wait"');
  const { file } = fixture(t, program, "counterexample");
  const run = invoke(import.meta.dirname, gamma, ["review", file, "--json"]);
  const { evidence } = JSON.parse(run.stdout);
  assert.equal(evidence.deadlock.status, "replayed");
  const answer = evidence.deadlock.trace.find(s => s.event === ready);
  assert.equal(answer.input.event.payload, false);
  assert.equal(evidence.deadlock.final.state, "Stopped");
});

test("one reply bit fixes a task result even without a live peer or an owner specification",t=>{
  const publisher=stripped("04-bench/exp5-publish/publish.gamma");
  for (const inverted of [false,true]) {
    const {dir}=project(t);
    const text=inverted ? publisher.replace("if decision.accepted","if !decision.accepted") : publisher;
    writeFileSync(join(dir,"protocol.gamma"),stripped("04-bench/exp5-publish/protocol.gamma"));
    writeFileSync(join(dir,"main.gamma"),text);
    const test=invoke(dir,gamma,["review","main.gamma","--brief","--out","result"]);
    assert.equal(test.status,0,test.stdout);
    const expected=inverted ? ["Published","Conflict"] : ["Conflict","Published"];
    assert.ok(test.stdout.includes("accepted=false → "+expected[0]+", accepted=true → "+expected[1]));
    const runs=JSON.parse(readFileSync(join(dir,"result/report.json"))).evidence.currentExecutions;
    const {rows:[row],proof}=runs.replyDecisions;
    assert.equal(row.status,"proved");
    assert.deepEqual(row.cells.map(c=>[...c.bits,c.state,c.variant]),[[false,"Returned",expected[0]],[true,"Returned",expected[1]]]);
    const script=readFileSync(join(dir,"result/current",proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    const rerun=spawnSync("z3",["-in","-smt2"],{encoding:"utf8",input:script});
    assert.equal(rerun.status,0,rerun.stderr);
    assert.deepEqual(rerun.stdout.trim().split(/\s+/),["sat","unsat","sat","unsat"]);
    assert.match(decisionLines(runs).join(" "),/Catalog.publish::Decided/);
    const stale=structuredClone(runs);
    stale.replyDecisions.digest="other build";
    assert.deepEqual(decisionLines(stale),[]);
    proof.expected[3]="unknown";
    assert.deepEqual(decisionLines(runs),[]);
  }
});

test("a proposed table must cover all combinations and survive a separate source query",async t=>{
  const code=source.replace("if allowed {","if allowed && r.logged {");
  const f=fixture(t,code);
  const runs=await f.probe();
  assert.equal(runs.status,"sampled");
  const [row]=runs.replyDecisions.rows;
  assert.equal(row.status,"proved");
  assert.deepEqual(row.fields,["allow_entry","logged"]);
  assert.deepEqual(row.cells.map(c=>c.state),["Refused","Refused","Refused","Allowed"]);
  assert.deepEqual(decisionLines(runs,true),[]);
  assert.match(decisionLines(runs).join(" "),/true, false → Refused.*true, true → Allowed/);
  const p=await program(gamma,f.file);
  const g={vertices:["Waiting","Allowed","Refused"].map(tag=>({tag})),
    edges:row.cells.map(c=>({src:0,dst:c.state==="Allowed"?1:2,event,
      replyInputs:row.fields.map((field,i)=>({field,value:c.bits[i]}))}))};
  const prove=()=>replyDecisions(gamma,f.file,p,g);
  assert.equal(prove().rows[0].status,"proved");
  g.edges[2].dst=1;
  assert.equal(prove().rows[0].status,"open");
  for (const edge of g.edges) edge.replyInputs.pop();
  assert.equal(prove().rows[0].status,"open");
  g.edges.length=2;
  assert.equal(prove(),undefined);
});

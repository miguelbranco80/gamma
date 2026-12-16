// Compare every incoming combination with the actual SQLite machine. A set
// of final answers alone cannot detect a permutation of two input labels.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { project } from "../verify-program.mjs";
import { invoke } from "./bare.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const answer = "Office.check::Answer";
const source = `module Archive
version 1
type Verdict { may_open: Bool, has_key: Bool }
external Office { send readonly check(timeout: Duration) -> Answer(Verdict) | TimedOut }
event { Finish }
states v1 {
  Checking
  Review { open: Bool, keyed: Bool }
  Lost
  terminal Granted
  terminal Refused
}
machine Archive uses Office {
  init() => { send Office.check(timeout: 1s) enter Checking }
  state Checking {
    ignore Finish
    on Office.check::Answer(r) => {
      let allowed = r.may_open && r.has_key
      enter Review { open: allowed, keyed: r.has_key }
    }
    on Office.check::TimedOut => enter Refused
  }
  state Review(s) {
    on Finish => {
      if s.open {
        if !s.keyed { enter Lost } else { enter Granted }
      } else { enter Refused }
    }
  }
  state Lost { ignore Finish }
}
view v1 -> String {
  Checking | Review => "wait"
  Lost => "lost"
  Granted => "granted"
  Refused => "refused"
}`;
const extra = (text, key, term) => text.replace("has_key: Bool", "has_key: Bool, " + key + ": Bool")
  .replace("let allowed = ", "let allowed = " + term + " && ");
const three = extra(source, "backup", "!r.backup");
const four = extra(three, "audit", "!r.audit");

// The first formal has the same name as the second actual. Swapping the
// order of evaluation or letting shadowed bindings leak changes the answer.
const extracted = four.replace("external Office", `type Flag = Bool
fn both(keyed: Bool, permitted: Bool) -> Flag {
  let received = keyed
  let keyed = permitted
  received && keyed
}
fn approve(value: Verdict) -> Bool {
  let r = value
  let keyed = r.may_open
  !r.audit && !r.backup && both(r.has_key, keyed)
}
fn invert(b: Bool) -> Bool { !b }
fn keep(b: Bool) -> Bool { invert(invert(b)) }
external Office`)
  .replace("!r.audit && !r.backup && r.may_open && r.has_key", "approve(r)")
  .replace("keyed: r.has_key", "keyed: keep(r.has_key)")
  .replace("if s.open", "if keep(s.open)").replace("if !s.keyed", "if invert(s.keyed)");

function automatic(t, text) {
  const { dir, verify } = project(t);
  const file = join(dir, "sample.gamma"), out = join(dir, "model");
  writeFileSync(file, text);
  const check = invoke(dir, gamma, ["verify", file, "--automatic", "--json", "--out", out]);
  assert.equal(check.status, 0, check.stderr + check.stdout.slice(0, 700));
  const archive = readArchive(out);
  const g = graph(archive);
  const edges = g.edges.filter(e => e.event === answer);
  return { dir, file, out, verify, archive, g, edges, report: archive.report,
    probe(candidate = text) {
      writeFileSync(file, candidate);
      return crosscheck(gamma, file, out);
    } };
}

function decide(machine, payload, corrupt = false) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "worker", nowMs: () => 0 });
  try {
    db.createInstance(machine, "i", {});
    const [{ attemptId, claimGen }] = db.claimPendingOutbox("i", 0, machine.protocol.command);
    db.dispatchEvent(machine, "i", { kind: answer, attemptId, claimGen, payload });
    if (corrupt) db.db.exec("UPDATE envelopes SET state_json=json_set(state_json, '$.value.keyed', json('false'))");
    const saved = db.getState("i").state;
    db.dispatchEvent(machine, "i", { kind: "Finish" });
    return { saved, final: db.getState("i").state.tag };
  } finally { db.close(); }
}

function results(g, edge) {
  return [...g.outgoing[edge.dst].values()].map(i => g.edges[i]).filter(e => e.event === "Finish")
    .map(e => g.vertices[e.dst].tag).sort();
}

test("two, three and four reply fields agree with every independently executed combination", async t => {
  const bits = [false, true];
  let total = 0;
  for (const text of [source, three, four]) {
    const { file, g, report, edges, probe } = automatic(t, text);
    const { archiveMachine: machine } = (await compile(gamma, file)).bindings;
    assert.deepEqual(report.inputCoverage.openGuards, []);
    assert.deepEqual(report.projection.replyFlags, {});
    assert.equal(report.weakFairness.length, 1);
    assert.ok(!g.vertices.some(v => v.tag === "Lost"));
    assert.equal((await probe()).status, "sampled");
    let count = 0;
    for (const mayOpen of bits) for (const hasKey of bits)
    for (const backup of text === source ? [false] : bits) for (const audit of text === four ? bits : [false]) {
      const payload = { mayOpen, hasKey }, fields = { may_open: mayOpen, has_key: hasKey };
      if (text !== source) fields.backup = payload.backup = backup;
      if (text === four) fields.audit = payload.audit = audit;
      assert.deepEqual(report.projection.replyInputs[answer], Object.keys(fields).sort());
      const matches = edges.filter(e => e.replyInputs.every(r => fields[r.field] === r.value));
      assert.equal(matches.length, 1);
      const [edge] = matches;
      const open = hasKey && mayOpen && !audit && !backup;
      const final = open ? "Granted" : "Refused";
      assert.deepEqual(g.vertices[edge.dst].bits, { field_open: open, field_keyed: hasKey });
      assert.deepEqual(results(g, edge), [final]);
      assert.deepEqual(decide(machine, payload), { saved: { tag: "Review", value: { open, keyed: hasKey } }, final });
      if (open) assert.equal(decide(machine, payload, true).final, "Lost");
      count++;
    }
    assert.equal(edges.length, count);
    total += count;
  }
  assert.equal(total, 28);
});

test("the ordinary and policy graphs exclude an impossible stop, but a real stop replays", async t => {
  const { verify, file, dir, probe } = automatic(t, four);
  const policy = `contract {
    invariant checked: always (view(v1) == "granted" ==> seen(Office.check::Answer where has_key == true))
    witness open: view(v1) == "granted"
  }`;
  const owner = verify(four, policy, "bounded").report;
  assert.equal(owner.policyPreservation.status, "preserved");
  assert.equal(owner.policyPreservation.splitActions, 0);
  assert.equal(owner.policyPreservation.fairnessGroups, 1);
  const row = owner.witnesses[0].trace[1];
  assert.deepEqual(row.replyInputs, [
    { field: "audit", value: false }, { field: "backup", value: false },
    { field: "has_key", value: true }, { field: "may_open", value: true },
  ]);
  assert.deepEqual(row.seenFlags, [answer + ".has_key=true"]);
  const witness = owner.witnesses[0].execution;
  assert.equal(witness.status, "replayed", witness.reason);
  assert.deepEqual(witness.inputs[1].event.payload, { mayOpen: true, hasKey: true, audit: false, backup: false });
  verify(source + "\ncontract { invariant safe: always (!in Lost) }", null, "bounded");

  // Requires three false fields at once. The default one-at-a-time
  // record samples cannot reach this combination.
  const broken = four.replace("r.may_open && r.has_key", "r.may_open && !r.has_key");
  const changed = await probe(broken);
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.replayed, true);
  const result = JSON.parse(invoke(dir, gamma, ["review", file, "--json"]).stdout);
  const deadlock = result.evidence.deadlock;
  assert.equal(deadlock.status, "replayed", deadlock.error);
  assert.equal(deadlock.final.state, "Lost");
  const payload = deadlock.trace.find(s => s.event === answer).input.event.payload;
  assert.deepEqual(payload, { mayOpen: true, hasKey: false, audit: false, backup: false });
});

test("nested helpers preserve the inline decision, its history and a real failing example", async t => {
  const { archive, edges, g, report, file, verify, probe } = automatic(t, extracted);
  const inline = automatic(t, four).archive;
  const conditional = automatic(t, extracted.replace("!r.audit && !r.backup && both(r.has_key, keyed)",
    "if !r.audit && !r.backup { let allow = both(r.has_key, keyed) allow } else { false }"));
  assert.equal(archive.tla, inline.tla);
  assert.equal(conditional.archive.tla, inline.tla);
  assert.equal(archive.cfg, inline.cfg);
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.deepEqual(report.projection.replyFlags, {});
  assert.equal(edges.length, 16);
  const { archiveMachine: machine } = (await compile(gamma, file)).bindings;
  const { archiveMachine: branched } = (await compile(gamma, conditional.file)).bindings;
  for (let mask = 0; mask < 16; mask++) {
    const mayOpen = !!(mask & 1), hasKey = !!(mask & 2), backup = !!(mask & 4), audit = !!(mask & 8);
    const payload = { mayOpen, hasKey, backup, audit };
    const expected = mask === 3 ? "Granted" : "Refused";
    const inputs = { may_open: mayOpen, has_key: hasKey, backup, audit };
    const selected = edges.filter(e => e.replyInputs.every(r => inputs[r.field] === r.value));
    assert.equal(selected.length, 1);
    assert.deepEqual(results(g, selected[0]), [expected]);
    for (const m of [machine, branched]) {
      assert.deepEqual(decide(m, payload), {
        saved: { tag: "Review", value: { open: mask === 3, keyed: hasKey } }, final: expected,
      });
    }
    if (mask === 3) assert.equal(decide(machine, payload, true).final, "Lost");
  }
  const policy = `contract {
    invariant safe: always (view(v1) != "lost")
    invariant checked: always (view(v1) == "granted" ==> seen(Office.check::Answer where may_open == true))
    witness granted: view(v1) == "granted"
  }`;
  const owner = verify(extracted, policy, "bounded").report;
  assert.equal(owner.policyPreservation.status, "preserved");
  assert.equal(owner.policyPreservation.splitActions, 0);
  assert.equal(owner.policyPreservation.fairnessGroups, 1);
  assert.deepEqual(owner.witnesses[0].trace[1].seenFlags, [answer + ".may_open=true"]);
  assert.equal(owner.witnesses[0].execution.status, "replayed");
  const broken = extracted.replace("received && keyed", "!received && keyed");
  const changed = await probe(broken);
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.replayed, true);
  const unsafe = verify(broken, policy, "counterexample").report;
  assert.equal(unsafe.diagnostics[0].code, "E0807");
  assert.equal(unsafe.trace.at(-1).state, "Lost");
  assert.equal(unsafe.claims[0].execution.status, "replayed");
});

test("a helper can read the reply record after the next event has arrived", async t => {
  const saved = source.replace("Review { open: Bool, keyed: Bool }", "Review(Verdict)")
    .replace(/let allowed = .*\n\s*enter Review \{.*\}/, "enter Review(r)")
    .replace("if s.open", "if s.has_key && s.may_open").replace("if !s.keyed", "if !s.has_key");
  const helper = saved.replace("external Office", `fn valid(data: Verdict) -> Bool {
  let row = data with { may_open: data.has_key && data.may_open }
  row.may_open
}
external Office`).replace("if s.has_key && s.may_open", "if valid(s)");
  const { archive, edges, g, file, report, probe } = automatic(t, helper);
  assert.equal(archive.tla, automatic(t, saved).archive.tla);
  assert.deepEqual(report.projection.savedBooleans, { field_has_key: ["Review"], field_may_open: ["Review"] });
  assert.deepEqual(report.inputCoverage.openGuards, []);
  assert.equal(edges.length, 4);
  const { archiveMachine: machine } = (await compile(gamma, file)).bindings;
  for (const e of edges) {
    const [{ value: hasKey }, { value: mayOpen }] = e.replyInputs;
    const expected = hasKey && mayOpen ? "Granted" : "Refused";
    assert.deepEqual(g.vertices[e.dst].bits, { field_has_key: hasKey, field_may_open: mayOpen });
    assert.deepEqual(results(g, e), [expected]);
    assert.equal(decide(machine, { hasKey, mayOpen }).final, expected);
  }
  const wrong = await probe(helper.replace("data.has_key &&", "!data.has_key &&"));
  assert.equal(wrong.status, "disagreement", wrong.error);
  assert.equal(wrong.disagreement.replayed, true);
});

test("repeating a field in a guard and a public result cannot change its value", async t => {
  const text = `module Receipt
version 1
type ResultTag = Shared | Private | Denied
type Verdict { allow: Bool, visible: Bool }
external Office { send readonly check(timeout: Duration) -> Answer(Verdict) | TimedOut }
states v1 { Checking terminal Done(ResultTag) }
machine Receipt uses Office {
  init() => { send Office.check(timeout: 1s) enter Checking }
  state Checking {
    on Office.check::Answer(r) => {
      if r.allow { enter Done(if r.visible && r.allow { Shared } else { Private }) }
      else { enter Done(Denied) }
    }
    on Office.check::TimedOut => enter Done(Denied)
  }
}
view v1 -> String {
  Checking => "waiting"
  Done(tag) => match tag { Shared => "public" Private => "internal" Denied => "no" }
}`;
  const { g, edges, report, probe } = automatic(t, text);
  assert.deepEqual(report.projection.replyInputs[answer], ["allow", "visible"]);
  assert.equal(edges.length, 4);
  assert.deepEqual(report.inputCoverage.openGuards, []);
  for (const e of edges) {
    const [{ value: allow }, { value: visible }] = e.replyInputs;
    assert.equal(g.vertices[e.dst].visible.v1, !allow ? "no" : visible ? "public" : "internal");
  }
  assert.equal((await probe()).status, "sampled");
  const changed = await probe(text.replace("if r.visible", "if !r.visible"));
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.replayed, true);
});

test("a text comparison stays open exactly where the known operands permit it", async t => {
  const both = extra(source, "hidden", "opaque(r)").replace("hidden: Bool", "hidden: String")
    .replace("external Office", 'fn opaque(v: Verdict) -> Bool { v.hidden == "yes" }\nexternal Office');
  const either = both.replace("opaque(r) && r.may_open && r.has_key", "!(!r.has_key || opaque(r) || !r.may_open)");
  for (const text of [both, either]) {
    const { report, g, file, edges, probe } = automatic(t, text);
    assert.deepEqual(report.projection.replyInputs[answer], ["has_key", "may_open"]);
    assert.equal(report.inputCoverage.openGuards.length, 1);
    assert.equal(edges.length, 4);
    const { archiveMachine: m } = (await compile(gamma, file)).bindings;
    for (const e of edges) {
      const [{ value: hasKey }, { value: mayOpen }] = e.replyInputs;
      const possible = hasKey && mayOpen ? ["Granted", "Refused"] : ["Refused"];
      assert.deepEqual(results(g, e), possible);
      const actual = ["no", "yes"].map(hidden => decide(m, { mayOpen, hasKey, hidden }).final);
      assert.deepEqual([...new Set(actual)].sort(), possible);
    }
    assert.equal((await probe()).status, "sampled");
  }
});

test("an owner observation cannot replace an ordinary field at the expansion limit", t => {
  const text = extra(four, "verified", "r.verified");
  const { report, edges, verify } = automatic(t, text);
  assert.equal(edges.length, 16);
  assert.deepEqual(report.projection.replyInputs[answer], ["audit", "backup", "has_key", "may_open"]);
  assert.equal(report.inputCoverage.openGuards.length, 1);
  const policy = `contract {
    invariant observed: always (seen(Office.check::Answer where verified == true) ==> seen(Office.check::Answer))
  }`;
  const refused = verify(text, policy, "unverified").report;
  assert.equal(refused.diagnostics[0].code, "E0826");
  assert.match(refused.diagnostics[0].message, /changed ordinary reply field may_open/);
  assert.equal(refused.policyPreservation, null);
});

test("a missing tuple or a wrong field cannot validate a graph even if all marginal values remain", async t => {
  const { out, archive, probe } = automatic(t, source);
  const file = join(out, "Archive.tla");
  for (const [from, to] of [
    ["Reply input may_open = true", "Reply input may_open = false"],
    ["Reply input may_open = true", "Reply input has_key = true"],
    ["Reply input has_key = true", ""],
  ]) {
    writeFileSync(file, archive.tla.replace(from, to));
    const result = await probe();
    assert.equal(result.status, "unverified");
    assert.match(result.error, /input/);
  }
  // This edit preserves all four labels and every edge but permutes
  // their meanings. Only the actual executable can expose it.
  writeFileSync(file, archive.tla.replace(/Reply input may_open = (true|false)/g,
    (_, v) => "Reply input may_open = " + (v !== "true")));
  const wrong = await probe();
  assert.equal(wrong.status, "disagreement", wrong.error);
  assert.equal(wrong.disagreement.replayed, true);
});

// Read the generated action labels directly. For an opaque single
// operand both values must be possible where the other operands permit.
// A repeated input, by contrast, must have one value throughout.
test("all Boolean operator pairs, including repeated and hidden operands",t=>{
  const {dir} = project(t);
  const file = join(dir,"chain.gamma");
  const operators = {"&&":(a,b)=>a&&b, "||":(a,b)=>a||b, "==":(a,b)=>a===b, "!=":(a,b)=>a!==b};
  function model(body, extracted = false) {
    const aliases = "let row = r let a = row.a let b = row.b let c = row.c";
    writeFileSync(file,`module Chain
version 1
type R { a: Bool, b: Bool, c: Bool }
fn word(data: Bool) -> String { if data { "yes" } else { "no" } }
fn opaque(data: Bool) -> Bool { word(data) == "yes" }
${extracted ? "fn decide(r: R) -> Bool { "+aliases+" "+body+" }" : ""}
external Office { send readonly check(timeout: Duration) -> Answer(R) | TimedOut }
states v1 { Waiting terminal Yes terminal No }
machine Chain uses Office {
 init() => { send Office.check(timeout: 1s) enter Waiting }
 state Waiting {
  on Office.check::Answer(r) => {
    ${extracted ? "" : aliases}
    if ${extracted ? "decide(r)" : body} { enter Yes } else { enter No }
  }
  on Office.check::TimedOut => enter No
 }
}`);
    const run = invoke(dir,gamma,["tla",file,dir]);
    assert.equal(run.status,0,run.stderr);
    const tla = readFileSync(join(dir,"Chain.tla"),"utf8");
    const actions = [...tla.matchAll(/^Step_Waiting_Office_check__Answer(?:_[0-9]+)? ==\n((?: .+\n)+)/gm)].map(m=>{
      const flags = [...m[1].matchAll(/Reply input (\w+) = (true|false)/g)].map(([,k,v])=>[k,v==="true"]);
      const target = m[1].match(/state' = "(Yes|No)"/);
      assert.ok(target,m[1]);
      return {flags,result:target[1]==="Yes"};
    });
    return x=>new Set(actions.filter(s=>s.flags.every(([k,v])=>x[k]===v)).map(s=>s.result));
  }
  const bit = [false,true];
  let direct=0, opaque=0;
  for (const [op,f] of Object.entries(operators)) for (const [next,g] of Object.entries(operators)) {
    for (const mask of ["repeat","direct",0,1,2]) {
      const terms = ["a","b",mask==="repeat" ? "a" : "c"];
      const hidden = typeof mask==="number";
      if (hidden) terms[mask]="opaque("+terms[mask]+")";
      const body = "("+terms[0]+" "+op+" "+terms[1]+") "+next+" "+terms[2];
      const possible = model(body);
      const throughHelper = model(body,true);
      for (const a of bit) for (const b of bit) for (const c of bit) {
        if (((mask==="repeat" || mask===2) && c) || (mask===1 && b) || (mask===0 && a)) continue;
        const values = [a,b,mask==="repeat" ? a : c];
        const expected = new Set();
        for (const unseen of bit) {
          if (hidden) values[mask]=unseen;
          expected.add(g(f(values[0],values[1]),values[2]));
        }
        assert.deepEqual(possible({a,b,c}),expected,body+" for "+JSON.stringify({a,b,c}));
        assert.deepEqual(throughHelper({a,b,c}),expected,"helper "+body+" for "+JSON.stringify({a,b,c}));
        if (hidden) opaque++;
        else direct++;
      }
    }
  }
  assert.deepEqual({direct,opaque},{direct:192,opaque:192});

  // The condition and either answer may themselves be unknown. Compare
  // with both actual values of the hidden operand, even for equal arms.
  const arms = [["b","c"],["b","false"],["b","true"],["true","c"],["false","c"],
    ["true","false"],["false","true"],["b","b"]];
  for (const [yes,no] of arms) for (const hidden of ["a","b","c",null]) {
    const term = name => hidden === name ? "opaque(" + name + ")" : name;
    const body = "(if " + term("a") + " { let x = " + term(yes) + " x } else { " + term(no) + " })";
    const inline = model(body), helper = model(body, true);
    for (const a of bit) for (const b of bit) for (const c of bit) {
      const expected = new Set(bit.map(unseen => {
        const row = { a, b, c, true: true, false: false };
        if (hidden) row[hidden] = unseen;
        return row[row.a ? yes : no];
      }));
      const detail = body + " for " + JSON.stringify({ a, b, c });
      assert.deepEqual(inline({ a, b, c }), expected, detail);
      assert.deepEqual(helper({ a, b, c }), expected, detail);
    }
  }
});

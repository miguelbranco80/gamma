import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { inductionChanges } from "../../compiler/bin/model/induction-text.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { stateInputs, stateInputLines } from "../../compiler/bin/model/state-inputs.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { variants } from "../auto-holdout/fresh/conference/variants.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const request = (r, name) => r.requests.find(row => row.operation === name);
const state = (r, name) => r.states.find(s => s.tag === name);
const paper = variants[0].source;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-induction-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  const prove = (source, keep = false) => {
    writeFileSync(file, source);
    const r = sourceFacts(gamma, file, keep ? dir : undefined);
    assert.equal(r.status, "proved", r.error);
    return r;
  };
  return { dir, file, prove };
}

test("a saved field can match different launch values before and after a handoff", async t => {
  const source = `module Rotation
version 1
type Badge { active_name: String, issue_id: String }
event { Change Finish }
external Audit { emit assigned(who: String) }
states v1 { Ready(Badge) Live(Badge) terminal Done(Badge) }
machine Rotation(first_name: String, next_name: String, ticket: String) uses Audit {
  init() => { enter Ready(Badge { active_name: first_name, issue_id: ticket }) }
  state Ready(b) {
    on Change => {
      emit Audit.assigned(next_name)
      enter Live(b with { active_name: next_name })
    }
    ignore Finish
  }
  state Live(b) {
    ignore Change
    on Finish => { enter Done(b with { active_name: first_name }) }
  }
}
view v1 -> String {
  Ready(b) => b.active_name
  Live(b) => b.active_name
  Done(b) => b.active_name
}
`;
  const {file,dir} = setup(t);
  function review(text,name) {
    writeFileSync(file,text);
    const p = invoke(dir,gamma,["review",file,"--out",name]);
    assert.equal(p.status,0,p.stdout+p.stderr);
    const report = JSON.parse(readFileSync(join(dir,name,"report.json")));
    const {currentInduction:proof,currentExecutions:runs} = report.evidence;
    assert.equal(proof.status,"proved");
    assert.equal(runs.status,"sampled");
    return {report,proof,runs,lines:stateInputLines(proof,runs),text:p.stdout};
  }
  const a = review(source,"original");
  const b = review(source.replace("Done(b with { active_name: first_name })","Done(b)"),"edited");
  assert.deepEqual(a.lines,["Fresh runs · saved.active_name equals start.first_name in Ready and Done.",
    "Fresh runs · saved.active_name equals start.next_name in Live."]);
  assert.deepEqual(b.lines,["Fresh runs · saved.active_name equals start.first_name in Ready.",
    "Fresh runs · saved.active_name equals start.next_name in Live and Done."]);
  for (const x of [a,b]) {
    const [{trace,matches}] = x.runs.stateInputs.examples;
    const {firstName,nextName} = trace[0].init;
    assert.notEqual(firstName,nextName);
    assert.deepEqual(matches.map(m=>m.value),[firstName,nextName,x===a ? firstName : nextName]);
    assert.match(x.text,/After Change in Live · start.next_name/);
  }
  assert.deepEqual(stateInputLines(a.proof,b.runs),[]);
  assert.deepEqual(b.runs.stateInputs.states,{Ready:"start.first_name",Live:"start.next_name",Done:"start.next_name"});
  const shifted = structuredClone(b.proof);
  state(shifted,"Ready").facts.find(f=>f.a==="saved.active_name" && f.b==="start.first_name").shift = 1;
  assert.deepEqual(stateInputLines(shifted,b.runs),[]);
  assert.ok(a.lines.every(line=>brief(a.report).includes(line)));
  const crowded = structuredClone(a.report);
  for (const k of ["recovery","batchRecovery","receiptPaths","reopenedReceipts","afterRead"])
    crowded.evidence[k] = {status:"unverified",error:"missing "+k};
  const text = brief(crowded);
  assert.doesNotMatch(text,/saved.active_name/);
  delete crowded.evidence.currentExecutions.stateInputs;
  assert.equal(brief(crowded),text);
  const edited = structuredClone(a.runs);
  edited.stateInputs.examples[0].matches.pop();
  assert.deepEqual(stateInputLines(a.proof,edited),[]);
  const split = structuredClone(a.runs);
  const [{trace,matches}] = split.stateInputs.examples;
  split.stateInputs.examples = matches.map(m=>({trace,matches:[m]}));
  assert.deepEqual(stateInputLines(a.proof,split),[]);
  // One launch input throughout or an uncommittable switch supplies no contrast.
  const fixed = review(source.replace("Live(b with { active_name: next_name })","Live(b)"),"fixed");
  assert.equal(fixed.runs.stateInputs,undefined);
  const guarded = review(source+"contract { enforce blocked on Audit.assigned(who) => who != who }","guarded");
  assert.ok(state(guarded.proof,"Live").facts.some(f=>f.a==="saved.active_name" && f.b==="start.next_name"));
  assert.equal(guarded.runs.stateInputs,undefined);
  // Alter the returned durable snapshot, leaving the generated decision
  // and its public string unchanged. This must not pass as a missing path.
  writeFileSync(file,source);
  const collect=stateInputs(a.proof);
  const example=a.runs.stateInputs.examples[0];
  for (const {step,state} of example.matches)
    collect.observe({frame:{context:example.trace[0].init,state:{tag:state}}},example.trace.slice(0,step+1));
  const read=SqliteGammaStore.prototype.getState;
  t.mock.method(SqliteGammaStore.prototype,"getState",function(...args) {
    const result=read.call(this,...args);
    if (result?.state.tag!=="Done") return result;
    const copy=structuredClone(result);
    copy.state.value.activeName="other";
    return copy;
  });
  const mismatch=await collect.replay(gamma,file);
  assert.equal(mismatch.disagreement?.check,"state inputs",JSON.stringify(mismatch));
  assert.match(mismatch.disagreement.reason,/SQLite saved different state/);
});

test("the bound and the meaning of attempts follow from successful steps, without a graph or a contract", t => {
  const { dir, prove } = setup(t);
  writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  const payout = stripped("04-bench/exp2-payout/payout.gamma");
  const a = prove(payout);
  const b = prove(payout.replace("attempts >= 5", "attempts >= 6"));
  const c = prove(payout.replace("p.attempts + 1", "1"));
  for (const name of ["Bank.bank_payout", "Bank.bank_lookup"]) {
    assert.deepEqual([a, b, c].map(p => request(p, name).upperBound), [5, 6, null]);
  }
  assert.deepEqual(request(a, "Bank.bank_payout").counters,
    ["Paying", "Reconciling", "RetryWait"].map(state => ({ state, field: "saved.attempts", shift: 0 })));
  assert.deepEqual(request(c, "Bank.bank_payout").counters, []);
  assert.deepEqual(inductionChanges(a, c).filter(d => d.kind === "request-bound").map(d => [d.from, d.to]),
    [[5,null], [5,null]]);
  assert.deepEqual(inductionChanges(a, b).filter(d => d.kind === "request-bound").map(d => [d.from, d.to]),
    [[5,6], [5,6]]);
  assert.ok(inductionChanges(a, c).some(d => d.kind === "induction" && d.fact.a === "queued(Bank.bank_payout)" && d.subject === "Paying"));
  assert.ok(inductionChanges(a, c).some(d => d.kind === "ranking" && d.condition.operation === "Bank.bank_payout"));
  assert.ok(!inductionChanges(a,b).some(d => d.kind === "ranking"));
  assert.ok(state(a, "RetryWait").facts.some(f => f.a === "saved.attempts" && f.op === "<=" && f.b === 4));
  assert.ok(a.stats.rounds > 2);
});

test("a false postcondition fails in Z3 and a false reported bound fails on actual code", async t => {
  const { file, dir, prove } = setup(t);
  const proof = prove(stripped("04-bench/exp2-payout/intro/payout.gamma"), true);
  const script = readFileSync(join(dir, proof.proof.file), "utf8");
  assert.equal(hash(script), proof.proof.digest);
  assert.match(script, /; init -> Paying at L/);
  const solve = input => {
    const p = spawnSync("z3", ["-in", "-smt2"], { input, encoding: "utf8" });
    assert.equal(p.status, 0, p.stdout + p.stderr);
    return p.stdout.trim().split(/\s+/);
  };
  assert.deepEqual(solve(script), ["sat", "unsat"]);
  assert.deepEqual(solve(script.replace("(<= (+ 0 (ite true 1 0)) 1)", "(<= (+ 0 (ite true 1 0)) 0)")), ["sat", "sat"]);
  assert.throws(() => inductionPlan(gamma, file, "other"), /changed during/);
  const out = join(dir, "model");
  const p = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  const check = r => crosscheck(gamma, file, out, undefined, r);
  const good = await check(proof);
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.induction.comparisons > 0);
  assert.equal(good.explored.induction.decisions, good.explored.decisions);
  const stale = await check({ ...proof, digest: "other" });
  assert.equal(stale.status, "unverified");
  assert.match(stale.error, /changed since source induction/);
  const partial = await check({ status: "unverified", digest: "other" });
  assert.equal(partial.status, "unverified");
  assert.match(partial.error, /changed since source induction/);
  const wrong = structuredClone(proof);
  request(wrong, "Bank.pay").upperBound = 0;
  const bad = await check(wrong);
  assert.equal(bad.status, "disagreement", bad.error);
  assert.equal(bad.disagreement.check, "induction");
  assert.equal(bad.disagreement.replayed, true);
  assert.deepEqual([bad.disagreement.left, bad.disagreement.right], [1, 0]);
});

test("a saved score is restricted on every visit, including updates that stay in the same state", t => {
  const { file, dir, prove } = setup(t);
  const facts = r => state(r, "OneReport").facts;
  const a = prove(paper);
  const b = prove(variants.find(v => v.id === "six-point-scale").source);
  const c = prove(variants.find(v => v.id === "overwrite-mark").source);
  const max = r => facts(r).find(f => f.a === "saved.score" && f.op === "<=")?.b;
  assert.deepEqual([a,b,c].map(max), [5,6,undefined]);
  assert.ok(facts(a).some(f => f.a === "saved.score" && f.op === ">=" && f.b === 1));
  assert.ok(facts(a).some(f => f.a === "saved.reviewer" && f.op === "!=" && f.b === "start.author"));
  assert.ok(inductionChanges(a,b).some(x => x.text.includes("score is at most 5")));
  assert.deepEqual(inductionChanges(b,a).filter(x => x.kind === "induction" && x.fact.a === "saved.score"), []);
  const impossible = prove(paper.replace("total >= 9", "total >= 999"));
  assert.equal(state(a, "Oral").excluded, false);
  assert.equal(state(impossible, "Oral").excluded, true);
  assert.deepEqual(state(impossible, "Oral").facts, []);
  const p = invoke(dir, gamma, ["review", file, "--out", "review"]);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.match(p.stdout, /No fresh path reaches Oral/);
  assert.match(p.stdout, /reviewer differs from start.author/);
  const r = JSON.parse(readFileSync(join(dir,"review/report.json")));
  assert.equal(hash(readFileSync(join(dir, "review/current/induction.smt2"))), r.evidence.currentInduction.proof.digest);
});

test("a single reply per attempt really is a separate assumption", async t => {
  const { file, prove } = setup(t);
  const proof = prove(stripped("04-bench/exp7-pi/driver/parallel.gamma"));
  assert.equal(request(proof, "Api.next").upperBound, null);
  assert.deepEqual(request(proof, "Api.next").withSingleReply, { trigger: "Api.fast", upperBound: 1 });
  const { bindings: { parallelMachine: m } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "dispatch", nowMs: () => 0 });
  t.after(() => db.close());
  const before = db.createInstance(m, "example", {});
  const { attemptId, claimGen } = db.claimPendingOutbox("example", 0).find(c => c.kind === "Api.fast");
  const event = { kind: "Api.fast::Ready", attemptId, claimGen };
  assert.equal(db.dispatchEvent(m, "example", event).accepted, true);
  assert.equal(db.dispatchEvent(m, "example", event).duplicate, true);
  assert.deepEqual(db.claimPendingOutbox("example", 0).map(c => c.kind), ["Api.next"]);
  // The pure decision itself will accept two copies.
  let next = 3;
  const run = state => m.step(state, event, () => next++, 0, {});
  const a = run(before.state), b = run(a.nextState);
  assert.deepEqual([...a.outboxCmds, ...b.outboxCmds].map(c => c.kind), ["Api.next","Api.next"]);
});

test("nested optional branches issue at most three requests and inner bindings do not escape", async t => {
  const { file, prove } = setup(t);
  const r = prove(`module Probe
version 1
external Repo { send readonly lookup(value: Nat, timeout: Duration) -> Hit | TimedOut }
event { Read(Option<Nat>), Finish }
states v1 { Idle(Option<Nat>) Waiting(Nat) terminal Done(Nat) }
machine Probe(n:Nat) uses Repo {
  init(initial:Option<Nat>) => enter Idle(initial)
  state Idle(saved) {
    ignore Finish
    on Read(payload) => {
      if let Some(n) = saved {
        if let Some(n) = payload {
          send Repo.lookup(n, timeout: 1s)
          send Repo.lookup(n, timeout: 1s)
        } else {
          send Repo.lookup(n, timeout: 1s)
        }
      } else {
        send Repo.lookup(n, timeout: 1s)
        send Repo.lookup(n, timeout: 1s)
        send Repo.lookup(n, timeout: 1s)
      }
      enter Waiting(n)
    }
  }
  state Waiting(x) {
    ignore Read
    ignore Repo.lookup::Hit, Repo.lookup::TimedOut
    on Finish => enter Done(x)
  }
}`);
  assert.equal(request(r, "Repo.lookup").upperBound, 3);
  assert.ok(state(r, "Waiting").facts.some(f => f.a === "saved" && f.op === "==" && f.b === "start.n"));
  const { bindings: { probeMachine: m } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "scope", nowMs: () => 0 });
  t.after(() => db.close());
  const some = value => ({ tag: "Some", value });
  const none = { tag: "None" };
  for (const [initial, payload, expected] of [[none, none, [11,11,11]], [some(7), none, [7]], [some(7), some(2), [2,2]]]) {
    const id = String(expected.length);
    db.createInstance(m, id, { n: 11, initial });
    const after = db.dispatchEvent(m, id, { kind: "Read", payload });
    assert.deepEqual(after.state, { tag: "Waiting", value: 11 });
    assert.deepEqual(db.claimPendingOutbox(id, 0).map(c => c.payload.value), expected);
  }
});

test("unsupported tests admit both arms, and omitting initial refinements can admit invalid starts", t => {
  const { prove } = setup(t);
  const r = prove(paper.replace("if total >= 9", 'if r.reviewer + "!" == first.reviewer'));
  assert.ok(r.gaps.some(s => s.startsWith("Either test result")));
  for (const name of ["Oral","Poster"]) assert.equal(state(r, name).excluded, false);
  const noInputs = prove(`module Absent
version 1
type Impossible = Int where self > 4 && self <= 3
states v1 { terminal End(Int) }
machine Absent(n: Impossible) { init() => enter End(n) }`);
  assert.equal(state(noInputs, "End").excluded, false);
  assert.match(noInputs.limits.join(" "), /actual start/);
});

test("an immediate deferred input has its own induction step, including any request it queues", async t => {
  const { file, dir, prove } = setup(t);
  const r = prove(`module Inbox
version 1
external Box { send readonly read(n: Nat, timeout: Duration) -> Saved | TimedOut }
event { Put(Nat), Release }
states v1 { Held Open Waiting(Nat) terminal Done }
machine Inbox uses Box {
  init() => enter Held
  state Held {
    defer Put
    on Release => enter Open
  }
  state Open {
    ignore Release
    on Put(n) => {
      send Box.read(n, timeout: 2s)
      enter Waiting(1)
    }
  }
  state Waiting(count) {
    ignore Put, Release
    on Box.read::{Saved | TimedOut} => enter Done
  }
}`);
  assert.equal(request(r, "Box.read").upperBound, 1);
  const out = join(dir, "model");
  const p = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  const result = await crosscheck(gamma, file, out, undefined, r);
  assert.equal(result.status, "sampled", result.error);
  const { decisions, induction, tried, invalid, failed } = result.explored;
  assert.ok(decisions > tried - invalid - failed);
  assert.equal(decisions, induction.decisions);
  const { bindings: { inboxMachine: m } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "replay", nowMs: () => 0 });
  t.after(() => db.close());
  db.createInstance(m, "test", {});
  db.dispatchEvent(m, "test", { kind: "Put", payload: 37 });
  assert.equal(db.getState("test").state.tag, "Held");
  db.dispatchEvent(m, "test", { kind: "Release" });
  assert.deepEqual(db.getState("test").state, { tag: "Waiting", value: 1 });
  assert.deepEqual(db.claimPendingOutbox("test", 0).map(c => c.payload.n), [37]);
});

test("record helpers use a fresh scope, argument order, updates and both arms of a conditional", async t => {
  const { file, prove } = setup(t);
  const src = `module Weigh
version 1
type Load { id: String, weight: Int }
fn replace(weight: Int, item: Load) -> Load {
  let item = item with { weight: weight }
  item
}
fn choose(left: Load, right: Load, swap: Bool) -> Load {
  if swap { right } else { left }
}
event { Release }
states v1 { Held(Load) terminal Done }
machine Weigh(id: String, weight: Int, item: Load, swap: Bool) {
  init() => {
    let right = replace(weight, item)
    let left = Load { id: id, weight: weight }
    enter Held(choose(left, right, swap))
  }
  state Held(load) after 3s => Expired {
    on Release => enter Done
    on Expired => enter Done
  }
}`;
  for (const [i, code] of [src, src.replace("weight: weight }", "weight: item.weight }"),
    src.replace("weight: weight }", "weight: weight + 1 }")].entries()) {
    const proof = prove(code);
    const facts = state(proof, "Held").facts;
    assert.equal(facts.some(f => f.a === "saved.weight" && f.op === "==" && f.b === "start.weight"), i === 0);
    assert.ok(!facts.some(f => f.a === "saved.id" && f.op === "==" && f.b === "start.id"));
    const plan = inductionPlan(gamma, file, proof.digest);
    assert.deepEqual(plan.timers, [{ state: "Held", event: "Expired", delayMs: 3000 }]);
    assert.deepEqual(plan.callers, ["Release"]);
    const p = await program(gamma, file);
    for (const swap of [false, true]) {
      const init = { swap, id: "left", weight: 12, item: { id: "right", weight: 23 } };
      const { frame } = advance(p, undefined, { atMs: 0, init });
      assert.deepEqual(frame.state.value, { id: swap ? "right" : "left", weight: swap ? [12, 23, 13][i] : 12 });
    }
  }
});

test("terms for nested outgoing records distinguish text, numeric fields and omitted controls", t => {
  const { file, dir, prove } = setup(t);
  writeFileSync(join(dir, "protocol.gamma"), stripped("04-bench/exp4-payments/protocol.gamma"));
  const proof = prove(stripped("04-bench/exp4-payments/payout-v2.gamma"));
  const { handlers } = inductionPlan(gamma, file, proof.digest);
  const sends = handlers.flatMap(h => h.routes.flatMap(r => r.sends));
  const sent = sends.find(s => s.operation === "Bank.post");
  assert.deepEqual(sent.shape, {
    "sent.order.fee": "Int", "sent.order.net": "Int", "sent.order.gross": "Int",
    "sent.order.operation": "String", "sent.order.payee": "String", "sent.order.currency": "String",
    "sent.permit": "String",
  });
  assert.deepEqual(Object.keys(sent.fields).sort(), Object.keys(sent.shape).sort());
  assert.notEqual(sent.fields["sent.order.operation"], sent.fields["sent.order.payee"]);
  const entry = sends.find(s => s.operation === "Ledger.record");
  assert.ok(entry.fields["sent.item.payment.fee"]);
  assert.equal(entry.shape["sent.item.payment.fee"], "Int");
});

test("weaker bounds survive when a shift invalidates the strongest premise one field at a time", async t => {
  const names = Array.from({ length: 12 }, (_, i) => "v" + i);
  const fields = value => names.map((name, i) => name + ": " + value(i)).join(", ");
  const empty = "Row { " + fields(() => 0) + " }";
  const last = "row." + names.at(-1);
  for (const cap of [9, 10]) {
    const { file, dir, prove } = setup(t);
    const proof = prove(`module Window
version 1
type Row { ${fields(() => "Nat")} }
event { Push(Nat) Clear Edit(Nat) Finish }
states v1 { Open(Row) terminal Done(Nat) terminal Over }
machine Window {
  init() => enter Open(${empty})
  state Open(row) {
    on Push(n) => {
      let next = if n <= 9 { n } else { ${cap} }
      stay Open(Row { ${fields(i => i ? "row." + names[i - 1] : "next")} })
    }
    on Clear => stay Open(${empty})
    on Edit(n) => stay Open(row with { v0: if n < 8 { n } else { 8 } })
    on Finish => if ${last} > 9 { enter Over } else { enter Done(${last}) }
  }
}`, true);
    assert.equal(proof.stats.unresolved ?? 0, 0);
    const { facts } = state(proof, "Open");
    for (const name of names) {
      assert.ok(facts.some(f => f.a === "saved." + name && f.op === "<=" && f.b === cap));
    }
    assert.equal(state(proof, "Over").excluded, cap === 9);
    assert.deepEqual(invoke(dir, "z3", [proof.proof.file]).stdout.trim().split(/\s+/), ["sat", "unsat"]);
    const { bindings: { windowMachine: m } } = await compile(gamma, file);
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "shift", nowMs: () => 0 });
    t.after(() => db.close());
    db.createInstance(m, "one", {});
    for (let i = 0; i < names.length; i++) {
      const push = db.dispatchEvent(m, "one", { kind: "Push", payload: i ? 0 : 10 });
      assert.equal(push.accepted, true);
    }
    assert.equal(db.getState("one").state.value[names.at(-1)], cap);
    const result = db.dispatchEvent(m, "one", { kind: "Finish" });
    assert.equal(result.state.tag, cap === 9 ? "Done" : "Over");
  }
});

test("an interrupted search drops unresolved guesses and rechecks every retained fact", t => {
  const { file, dir } = setup(t);
  writeFileSync(file, `module Count
version 1
states v1 { terminal Done(Nat) }
machine Count { init() => enter Done(1) }`);
  const path = process.env.PATH;
  function attempt(answers, out) {
    // Interrupt only the first search batch. Use the real solver on the
    // optimizer, final certificate and all subsequent checks.
    writeFileSync(join(dir, "z3"), `#!/bin/sh
PATH=\${PATH#*:}
if [ "$1" != "-in" ]; then exec z3 "$@"; fi
query=$(cat)
case "$query" in
  *"(assert (or s0))"*) printf '%s\\n' '${answers}' ;;
  *) printf '%s\\n' "$query" | z3 "$@" ;;
esac
`, { mode: 0o755 });
    try {
      process.env.PATH = dir + delimiter + path;
      return sourceFacts(gamma, file, out);
    } finally { process.env.PATH = path; }
  }

  // The first checks are exclusion, at most zero, at least one and
  // at most one. Losing the lower bound leaves the upper bound intact.
  const partial = attempt("sat\nsat\nunknown\nunsat\ntimeout", dir);
  assert.equal(partial.status, "proved", partial.error);
  assert.ok(partial.stats.unresolved >= 2);
  assert.match(partial.gaps.join(" "), /unresolved/);
  assert.deepEqual(state(partial, "Done").facts, [{ a: "saved", op: "<=", b: 1 }]);
  const script = join(dir, partial.proof.file);
  assert.equal(hash(readFileSync(script)), partial.proof.digest);
  assert.deepEqual(invoke(dir, "z3", [script]).stdout.trim().split(/\s+/), ["sat", "unsat"]);

  // A bogus discovery of "at most zero" must fail the final check.
  const falseClaim = attempt("sat\nunsat\ntimeout");
  assert.equal(falseClaim.status, "unverified");
  assert.match(falseClaim.error, /certify/);
  assert.equal(falseClaim.digest, partial.digest);
  assert.equal(falseClaim.proof, undefined);
  assert.equal(falseClaim.states, undefined);
  for (const answer of ["timeout", "unknown\ntimeout", "sat\nsat", "sat\nerror\ntimeout"]) {
    const malformed = attempt(answer);
    assert.equal(malformed.status, "unverified");
    assert.match(malformed.error, /incomplete answer/);
  }
});

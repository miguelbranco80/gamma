// Pure matches in expressions and helpers use the same tags as handler
// cases. One safety check covers the whole expression, including eager
// subexpressions and only the selected branch of each conditional.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const some = value => ({ tag:"Some",value });
const none = { tag:"None" };
const ok = value => ({ tag:"Ok",value });
const err = value => ({ tag:"Err",value });
const trial = (expr, defs = "", input = "Option<Int>") => `module Trial
version 1
` + defs + `
event { Quote(` + input + `) }
states v1 { Ready terminal Done(Int) }
machine Trial {
  init() => enter Ready
  state Ready {
    on Quote(q) => enter Done(` + expr + `)
  }
}`;

function setup(t,text,library) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-pure-"));
  t.after(() => rmSync(dir,{ recursive:true, force:true }));
  const file = join(dir,"trial.gamma");
  writeFileSync(file,text);
  if (library) writeFileSync(join(dir,"formula.gamma"),library);
  const proof = sourceFacts(gamma,file,dir);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.evaluation.status,"analyzed",proof.evaluation.error);
  return { dir,file,proof,plan:inductionPlan(gamma,file,proof.digest),
    replay:() => expressionReplay(gamma,file,proof) };
}

async function failure(v, name = "ArithmeticError") {
  assert.ok(v.proof.evaluation.sites.some(s => s.status === "open"));
  const r = await v.replay();
  assert.equal(r?.status,"failed",JSON.stringify(r));
  assert.equal(r.firstFailure.name,name);
  return r.firstFailure.trace.at(-1).event.payload;
}

function solve(input) {
  const r = spawnSync("z3",["-in","-smt2"],{ input,encoding:"utf8",timeout:10000 });
  assert.equal(r.status,0,r.stderr + r.stdout);
  return r.stdout.trim().split(/\r?\n/);
}

test("compare selected values and failure conditions with fresh committed SQLite decisions",async t => {
  const expr = "match q { Err(code) => code - 1 Ok(q) => match q { None => 19 Some(n) => 96 / n } }";
  const a = setup(t,trial(expr,"","Result<Option<Int>, Int>"));
  const h = a.plan.handlers.find(x => x.event === "Quote");
  const [site] = h.sites;
  const term = h.routes[0].updates.saved;
  assert.ok(term && site.safe);
  assert.doesNotMatch(JSON.stringify(h.shape),/#/);
  const machine = (await compile(gamma,a.file)).bindings.trialMachine;
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"audit",nowMs:() => 0});
  t.after(() => store.close());
  let script = a.plan.smt;
  const expected = [];
  const literal = n => n < 0 ? "(- " + (-n) + ")" : String(n);
  const eq = (k,v) => "(= " + h.vars["input." + k] + " " + literal(v) + ")";
  function example(payload,conditions,result) {
    const id = "case" + expected.length;
    store.createInstance(machine,id,{});
    const run = () => store.dispatchEvent(machine,id,{kind:"Quote",payload});
    if (result === null) {
      assert.throws(run,ArithmeticError);
      assert.equal(store.getState(id).state.tag,"Ready");
    } else assert.deepEqual(run().state,{tag:"Done",value:result});
    // Deliberately leave every unused payload unconstrained. Require
    // satisfiability first so excluding an input cannot pass this test.
    const mismatch = result === null ? site.safe :
      "(or (not " + site.safe + ") (distinct " + term + " " + literal(result) + "))";
    script += "(push 1)\n(assert (and " + [h.domain,h.valid,site.when,...conditions].join(" ") + "))\n" +
      "(check-sat)\n(assert " + mismatch + ")\n(check-sat)\n(pop 1)\n";
    expected.push("sat","unsat");
  }
  example(ok(none),[eq("#isOk",true),eq("#Ok.#isSome",false)],19);
  for (const n of [-Number.MAX_SAFE_INTEGER,-7,-1,0,1,3,7,Number.MAX_SAFE_INTEGER]) {
    example(err(n),[eq("#isOk",false),eq("#Err",n)],n === -Number.MAX_SAFE_INTEGER ? null : n-1);
    example(ok(some(n)),[eq("#isOk",true),eq("#Ok.#isSome",true),eq("#Ok.#Some",n)],
      n === 0 ? null : Number(96n / BigInt(n)));
  }
  assert.deepEqual(solve(script),expected);
});

test("an earlier eager calculation cannot borrow a later condition, and short circuiting is respected",async t => {
  const f = `fn pick(q: Option<Int>) -> Int {
    let n = match q { Some(n) => n None => 1 }
    let unused = 9 / n
    if n == 0 { 0 } else { 1 }
  }`;
  assert.deepEqual(await failure(setup(t,trial("pick(q)",f))),some(0));
  const ignored = trial("fixed(Some(12 / (q - 1636)))","fn fixed(n: Option<Int>) -> Int { 7 }","Int");
  assert.equal(await failure(setup(t,ignored)),1636);
  const safe = setup(t,trial("match q { Some(n) => if n != 0 && 12 / n == 4 { 1 } else { 2 } None => 3 }"));
  assert.equal(safe.proof.evaluation.counts.proved,1);
  const cert = safe.proof.evaluation.proof;
  const text = readFileSync(join(safe.dir,cert.file),"utf8");
  assert.equal(hash(text),cert.digest);
  assert.deepEqual(solve(text),["unsat"]);
  assert.equal(await safe.replay(),undefined);
});

test("local and imported pure helpers resolve their own bindings, return tags and validate selected values",async t => {
  const library = `module Formula
version 1
fn base(q: Int) -> Int { q - 7283 }
fn pick(q: Option<Int>) -> Int { match q { Some(n) => 12 / base(n) None => 4 } }`;
  const defs = 'use "./formula.gamma"\nfn base(q: Int) -> Int { q }';
  assert.deepEqual(await failure(setup(t,trial("2 * Formula.pick(q)",defs),library)),some(7283));
  const tagged = trial("match raw(q) { Err(e) => 12 / (e - 7001) Ok(n) => 44 }",
    "fn raw(v: Option<Int>) -> Result<Int,Int> { match v { Some(x) => Err(x) None => Ok(1) } }");
  assert.deepEqual(await failure(setup(t,tagged)),some(7001));
  const alias = "type Positive = Int where self > 0\n";
  for (const text of [
    trial("skip(q)",alias+"fn skip(q: Option<Positive>) -> Int { 7 }"),
    trial("match checked(q) { None => 1 Some(n) => 2 }",alias+"fn checked(q: Option<Int>) -> Option<Positive> { q }"),
  ]) {
    const input = await failure(setup(t,text),"RefinementError");
    assert.equal(input.tag,"Some");
    assert.ok(input.value <= 0);
  }
  const impossible = trial("match q { Some(n) => 1 / n None => 8 / 0 }",
    "type Impossible = Int where self >= 1 && self < 1","Option<Impossible>");
  assert.deepEqual(await failure(setup(t,impossible)),none);
});

test("record projections preserve eager discarded fields, old references and shadowed bindings",async t => {
  const definitions = `type Line { amount: Int, rest: Int }
fn fee(x: Option<Int>) -> Line {
  let line = Line { amount: 119, rest: 9 }
  match x {
    Some(x) => line with { amount: 5, rest: 22 / (x - 2516) }
    None => line
  }
}`;
  const state = setup(t,trial("fee(q).amount",definitions));
  assert.deepEqual(await failure(state),some(2516));
  const nested = trial("match q { Err(e) => 0 Ok(q) => match q { Some(r) => 100 / (r.price - 7415) None => 3 } }",
    "type Reading { price: Int }","Result<Option<Reading>,Int>");
  assert.deepEqual(await failure(setup(t,nested)),ok(some({price:7415})));
});

test("a never-evaluated overflow cannot exclude a real None path at the next decision",async t => {
  const text = `module Shelf
version 1
event { Read }
states v1 { ShelfState(Option<Int>) terminal Done(Int) }
machine Shelf(keep: Bool, count: Int) {
  init() => enter ShelfState(if keep && count != 9007199254740991 { Some(count + 1) } else { None })
  state ShelfState(value) {
    on Read => {
      match value {
        Some(n) => enter Done(n)
        None => if count == 9007199254740991 { enter Done(8 / 0) } else { enter Done(0) }
      }
    }
  }
}`;
  const v = setup(t,text);
  assert.equal(v.proof.evaluation.sites[0].status,"proved");
  const replay = await v.replay();
  assert.equal(replay.firstFailure.trace[0].init.count,Number.MAX_SAFE_INTEGER);
  assert.equal(replay.firstFailure.trace[1].event.kind,"Read");
});

test("unsupported projections cannot reuse a shadowed input or prove a total calculation",async t => {
  const joined = trial('match q { Some(name) => if name + "x" == "ax" { 12 / 0 } else { 1 } None => 3 }',
    "","Option<String>");
  const deep = trial("match q { Some(a) => match a { Some(b) => match b { Some(c) => match c { Some(d) => " +
    "match d { Some(n) => 8 / n None => 0 } None => 0 } None => 0 } None => 0 } None => 0 }",
    "","Option<Option<Option<Option<Option<Int>>>>>").replace("machine Trial {","machine Trial(n: Int) {");
  for (const [text,status] of [[joined,"open"],[deep,"unsupported"]]) {
    const v = setup(t,text);
    assert.equal(v.proof.evaluation.counts[status],1);
    assert.equal(v.proof.evaluation.counts.proved,0);
    assert.equal(v.plan.handlers[1].routes[0].updates.saved,undefined);
  }
});

test("a rare nested match changes the actual outgoing request under the same inputs",async t => {
  const before = `module Slip
version 1
fn units(q: Result<Option<Int>,Int>) -> Int {
  match q {
    Ok(v) => match v { Some(n) => if n == 24061 { n + 1 } else { 0 } None => 0 }
    Err(e) => 0
  }
}
external Desk { send print(count: Int, timeout: Duration) -> Sent | TimedOut | UncertainCrash }
event { Quote(Result<Option<Int>,Int>) }
states v1 { Idle Sending terminal Done }
machine Slip uses Desk {
  init() => enter Idle
  state Idle {
    on Quote(q) => {
      let total = units(q)
      if total > 0 { send Desk.print(total, timeout: 1s) enter Sending }
      else { enter Done }
    }
  }
  state Sending {
    ignore Quote
    on Desk.print::{Sent | TimedOut | UncertainCrash} => enter Done
  }
}`;
  const a = setup(t,before), b = setup(t,before.replace("n + 1","n + 2"));
  const lines = [];
  printInduction(a.proof,s => lines.push(s));
  assert.doesNotMatch(lines.join("\n"),/#is(Some|Ok)|#(Some|Ok|Err)/);
  const selected = a.proof.prerequisites.find(r => r.target === "Sending");
  assert.ok(selected.facts.some(f => f.a === "input.#isOk" && f.b === true));
  assert.ok(selected.facts.some(f => f.a === "input.#Ok.#isSome" && f.b === true));
  const r = await sourcePair(gamma,[a.file,b.file],{ proof:{status:"unverified"},compatibility:{status:"compatible"},
    previousInduction:a.proof,currentInduction:b.proof });
  assert.equal(r.status,"changed",JSON.stringify(r));
  assert.deepEqual(r.change.inputs[1].event.payload,ok(some(24061)));
  assert.deepEqual([r.change.path,r.change.before,r.change.after],["requests[0].payload.count",24062,24063]);
});

test("the scheduler default window is safe to select, but adding a nonzero clock can overflow",async t => {
  const original = stripped("04-bench/exp1-scheduler/scheduler.gamma");
  const mutant = original.replace("if now > 9007199254740991 - window_ms", "if false");
  assert.notEqual(mutant, original);
  const v = setup(t, mutant);
  const site = name => v.proof.evaluation.sites.find(s => s.label === "let " + name)?.status;
  assert.equal(site("window_ms"),"proved");
  assert.equal(site("safe_until_ms"),"open");
  const { bindings } = await compile(gamma,v.file);
  const args = { taskId:"t",childId:"c",safeWindowMs:some(Number.MAX_SAFE_INTEGER) };
  for (const now of [0,1]) {
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"fresh",nowMs:() => now});
    try {
      const run = () => db.createInstance(bindings.taskSchedulerMachine,"t",args);
      if (!now) assert.equal(run().state.tag,"Running");
      else {
        assert.throws(run,ArithmeticError);
        assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM envelopes").get().n,0);
      }
    } finally { db.close(); }
  }
});

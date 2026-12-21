import assert from "node:assert/strict";
import { alteredPlan } from "./plan-mutation.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { induct, inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { requestLimitMessages } from "../../compiler/bin/model/request-limit-text.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const sample = name => readFileSync(join(import.meta.dirname,"../auto-holdout",name,"app.gamma"),"utf8");
const facts = p => p.requestLimits.rows.flatMap(r => r.facts);
const during = (p,event) => facts(p).find(f => f.event === event);
const factor = p => facts(p).find(f => f.op === "multipleOf")?.factor;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-numeric-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  function check(source, save = false) {
    writeFileSync(file,source);
    const result = sourceFacts(gamma,file,save ? dir : undefined);
    assert.equal(result.status,"proved",result.error);
    assert.notEqual(result.requestLimits.status,"unverified",result.requestLimits.error);
    return result;
  }
  return { dir,file,check };
}

const press = `module Press
version 1
event { Measure { width: Nat } Print }
external Printer { send readonly quote(width: Nat, timeout: Duration) -> Estimate | TimedOut }
states v1 { Empty Sized(Nat) Waiting terminal Done }
machine Press(maximum: Nat) uses Printer {
  init() => enter Empty
  state Empty {
    on Measure(m) => {
      let n = if m.width < maximum { m.width } else { maximum }
      enter Sized((n / 5) * 5)
    }
    ignore Print
  }
  state Sized(n) {
    on Measure(m) => {
      if m.width < n { stay Sized((m.width / 5) * 5) }
      else { stay Sized(n) }
    }
    on Print => { send Printer.quote(n, timeout: 4s) enter Waiting }
  }
  state Waiting {
    ignore Measure, Print
    on Printer.quote::{Estimate | TimedOut} => enter Done
  }
}`;

test("the last handled measurement replaces the old one, even on stay", async t => {
  const { dir,file,check } = setup(t);
  const p = check(press,true), result = p.requestLimits;
  assert.deepEqual(during(p,"Measure"),{ op:"<=",event:"Measure",source:"input.width",shift:0 });
  assert.equal(factor(p),5);
  assert.equal(result.proof.requires,result.history.digest);
  function solve(input) {
    const r = spawnSync("z3",["-in","-smt2"],{ input,encoding:"utf8",timeout:12000 });
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim().split(/\r?\n/);
  }
  for (const proof of [result.history,result.proof]) {
    const script = readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(solve(script),["sat","unsat"]);
    if (proof === result.proof) {
      // Change the last modulo check, leaving its premise unchanged.
      const tail = script.lastIndexOf(" 5) 0)");
      assert.ok(tail > 0);
      assert.deepEqual(solve(script.slice(0,tail) + " 11" + script.slice(tail+2)),["sat","sat"]);
    }
  }
  const graph = join(dir,"model");
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--out",graph]).status,0);
  const run = proof => crosscheck(gamma,file,graph,undefined,proof);
  const good = await run(p);
  assert.equal(good.status,"sampled",good.error);
  assert.ok(good.explored.induction.requestLimits > 0);
  for (const edit of [q => during(q,"Measure").shift--, q => facts(q).find(f => f.factor).factor = 11]) {
    const q = structuredClone(p);
    edit(q);
    const bad = await run(q);
    assert.equal(bad.status,"disagreement");
    assert.equal(bad.disagreement.replayed,true);
    assert.equal(bad.disagreement.target,"Printer.quote");
  }
  const stale = check(press.replace("stay Sized((m.width / 5) * 5)","stay Sized(n)"));
  assert.equal(during(stale,"Measure"),undefined);
  assert.equal(factor(stale),5);
  const neverRead = check(press.replace("ignore Print",
    "on Print => { send Printer.quote(0, timeout: 4s) enter Waiting }"));
  assert.equal(during(neverRead,"Measure"),undefined);
});

test("every enabled site counts, including a repeated send and a missing term", t => {
  const { file,check } = setup(t);
  const send = "send Printer.quote(n, timeout: 4s)";
  const repeated = press.replace(send,send + " " + send);
  assert.equal(factor(check(repeated)),5);
  const p = inductionPlan(gamma,file);
  const pair = p.handlers.flatMap(h => h.routes).find(r => r.sends.length === 2).sends;
  delete pair[1].fields["sent.width"];
  assert.throws(()=>induct(p),/Decision coverage mismatch/);
  const omitted=alteredPlan(gamma,file,raw=>{
    delete raw.handlers.flatMap(h=>h.routes).find(r=>r.sends.length===2).sends[1].fields["sent.width"];
  });
  assert.deepEqual(induct(omitted).requestLimits.rows,[]);
  assert.deepEqual(facts(check(press.replace(send,send + " " + send.replace("(n,","(n + 1,")))),[]);
  assert.equal(factor(check(press.replace(send,send.replace("(n,","(0,")))),undefined);
  const disabled = check(press.replace(send + " enter Waiting",
    "if n < 0 { " + send + " enter Waiting } else { enter Done }"));
  assert.deepEqual(facts(disabled),[]);
  assert.equal(disabled.requestLimits.stats.possibleFields,0);
});

test("a fitted cue stays within the interval only while selection enforces the tolerance", t => {
  const { check } = setup(t);
  const code = sample("radio");
  const limits = source => facts(check(source)).map(f => [f.op,f.source,f.shift]);
  const upper = ["<=","start.window",-5];
  assert.deepEqual(limits(code),[upper,[">=","start.window",-8]]);
  assert.deepEqual(limits(code.replace("cut.seconds + 3","cut.seconds + 4")),[upper,[">=","start.window",-9]]);
  assert.deepEqual(limits(code.replace("if fits(next","if true || fits(next")),[upper]);
  const transfer = check(stripped("04-bench/exp2-payout/tests/fixtures/transfer.gamma"));
  assert.deepEqual(facts(transfer),[{ op:"<=", source:"start.gross", shift:0 }]);
});

test("a selected payload may require a prior input even though the state does not", t => {
  const { check } = setup(t);
  for (const [type,selected,empty,other] of [
    ["Option<Nat>","Some","None","None"],
    ["Result<Nat,Nat>","Ok","Err(777)","Err(q)"],
    ["Result<Nat,Nat>","Err","Ok(777)","Ok(q)"],
  ]) {
    const update = "stay Panel(" + selected + "((n / 5) * 5))";
    const program = `module ProofSheet
version 1
event { Measure { width: Nat } Print }
external Printer { send readonly quote(width: Nat, timeout: Duration) -> Estimate | TimedOut }
states v1 { Panel(${type}) Waiting terminal Done }
machine ProofSheet(maximum: Nat) uses Printer {
  init() => enter Panel(${empty})
  state Panel(chosen) {
    on Measure(m) => {
      let n = if m.width < maximum { m.width } else { maximum }
      ${update}
    }
    on Print => {
      match chosen {
        ${other} => stay Panel(chosen)
        ${selected}(n) => { send Printer.quote(n, timeout: 4s) enter Waiting }
      }
    }
  }
  state Waiting {
    ignore Measure, Print
    on Printer.quote::{Estimate | TimedOut} => enter Done
  }
}`;
    assert.equal(during(check(program),"Measure").shift,0);
    for (const bad of [
      program.replace("Panel(" + empty + ")","Panel(" + selected + "(0))"),
      program.replace(update,"if n == 0 { stay Panel(chosen) } else { " + update + " }"),
      program.replace("stay Panel(chosen)","{ send Printer.quote(5, timeout: 4s) enter Waiting }"),
    ]) assert.equal(during(check(bad),"Measure"),undefined);
  }
});

// Keep the read replies and caller action identical across the two
// compiled builds. Inspect the next actual claim, if any, after the scan.
function queued(m,[minimum,maximum,stock,space,units]) {
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"trial",nowMs:()=>0 });
  try {
    const id = "C";
    db.createInstance(m,id,{ transfer:id,order:{ origin:"R",destination:"A",minimum,maximum } });
    const claim = () => db.claimPendingOutbox(id,0,m.protocol.command)[0];
    for (const [tag,depot,crates] of [["Counted","R",stock],["Measured","A",space]]) {
      const { kind,attemptId,claimGen } = claim();
      db.dispatchEvent(m,id,{ kind:kind+"::"+tag,attemptId,claimGen,payload:{ depot,crates,revision:depot } });
    }
    db.dispatchEvent(m,id,{ kind:"Scan",payload:{ destination:"A",units } });
    const next = claim();
    if (next) assert.equal(next.kind,"Pool.move");
    return next?.payload.load.units;
  } finally { db.close(); }
}

test("all four limits can be tight and each of the five facts has a separate SQLite control", async t => {
  const { file,check } = setup(t);
  const code = sample("supply"), p = check(code);
  const limits = facts(p);
  assert.equal(limits.length,5);
  assert.equal(factor(p),6);
  assert.equal(during(p,"Pool.stock::Counted").shift,-8);
  assert.equal(during(p,"Pool.space::Measured").shift,0);
  const [text] = requestLimitMessages(p.requestLimits,p.outgoing);
  assert.match(text,/start.order.minimum ≤ sent.load.units ≤ start.order.maximum/);
  assert.match(text,/last handled Pool.stock::Counted.crates − 8/);
  const build = async () => (await compile(gamma,file)).bindings.relocateMachine;
  const original = await build();
  assert.equal(queued(original,[12,12,20,12,12]),12);
  for (const [mutant,inputs,missing] of [
    [code.replace("stock > 8","stock > 5").replace("stock - 8","stock - 5"),
      [1,101,90,100,84], q => assert.equal(during(q,"Pool.stock::Counted").shift,-5)],
    [code.replace("smaller(spare, space)","smaller(spare, spare + space)"),
      [6,18,29,6,18], q => assert.equal(during(q,"Pool.space::Measured"),undefined)],
    [code.replace("smaller(limit, smaller","smaller(limit + 6, smaller"),
      [6,12,29,18,18], q => assert.ok(!facts(q).some(f => f.source === "start.order.maximum"))],
    [code.replace("units < order.minimum","units + 1 < order.minimum"),
      [13,40,20,20,12], q => assert.ok(!facts(q).some(f => f.source === "start.order.minimum"))],
    [code.replace("/ 6) * 6","/ 4) * 4"),
      [6,8,20,8,8], q => assert.equal(factor(q),4)],
  ]) {
    const q = check(mutant);
    missing(q);
    assert.equal(queued(original,inputs),undefined);
    assert.equal(queued(await build(),inputs),inputs.at(-1));
  }
  // Removing the positive lower refinement admits a previously invalid
  // start. The unchanged calculation can then request zero out of three.
  const zero = check(code.replace("self > 0","self >= 0"));
  assert.equal(during(zero,"Pool.stock::Counted").shift,0);
  const inputs = [0,100,3,20,0];
  assert.throws(() => queued(original,inputs),{ name:"RefinementError" });
  assert.equal(queued(await build(),inputs),0);
});

import assert from "node:assert/strict";
import {test} from "node:test";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {hash} from "../../compiler/bin/model/load.mjs";
import {sourceFacts,induct,inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {checkedTotals} from "../../compiler/bin/model/reply-totals.mjs";
import {replyTotalLines} from "../../compiler/bin/model/reply-total-text.mjs";
import {invoke} from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const stock=`module Roll
version 1
type Length = Nat where self <= 40
type Batch { remaining: Length, requested: Length }
type Reading { used: Length, serial: Length }
event { Cut { length: Length } Done }
external Saw {
  send cut(length: Length, timeout: Duration)
    -> Measured(Reading) | Declined | TimedOut | UncertainCrash
}
states v1 { Ready(Length) Busy(Batch) terminal Empty(Length) terminal Unknown }
machine Roll(size: Length) uses Saw {
  init() => enter Ready(size)
  state Ready(n) {
    on Cut(c) => {
      if c.length <= n {
        send Saw.cut(c.length, timeout: 1s)
        enter Busy(Batch { remaining: n, requested: c.length })
      } else { stay Ready(n) }
    }
    on Done => enter Empty(n)
  }
  state Busy(b) {
    ignore Cut
    defer Done
    on Saw.cut::Measured(m) => {
      if m.used <= b.requested { enter Ready(b.remaining - m.used) }
      else { enter Unknown }
    }
    on Saw.cut::Declined => enter Ready(b.remaining)
    on Saw.cut::{TimedOut | UncertainCrash} => enter Unknown
  }
}`;

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-reply-totals-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  function prove(source,save=false) {
    writeFileSync(file,source);
    const result=sourceFacts(gamma,file,save ? dir : undefined);
    assert.equal(result.status,"proved",result.error);
    return result;
  }
  return {dir,file,prove};
}

function solve(input) {
  const r=spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:12000});
  assert.equal(r.status,0,r.stderr);
  return r.stdout.trim().split(/\r?\n/);
}

test("a running total includes the waiting snapshot and every return to the same state",async t=>{
  const {dir,file,prove}=setup(t);
  const f=prove(stock,true),totals=f.replyTotals;
  assert.equal(totals.status,"proved",totals.error);
  assert.deepEqual(checkedTotals(f),[{from:"Busy",event:"Saw.cut::Measured",to:"Ready",
    opening:"start.size",carrier:{Ready:"saved",Busy:"saved.remaining",Empty:"saved"},stop:["Unknown"],
    amount:"input.used",mode:"sum"}]);
  assert.equal(totals.proof.requires,f.proof.digest);
  const proofs=[f.proof,totals.proof,f.guards.proof,f.assignments.proof];
  for (const proof of proofs) {
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(solve(script),proof.expected);
    if (proof===totals.proof) {
      // Replace addition with the latest reading, preserving every guard.
      const mutant=script.replaceAll(/\(\+ history (x\d+)\)/g,"$1");
      assert.deepEqual(solve(mutant),["sat","sat","sat"]);
    }
  }
  const graph=join(dir,"model");
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--out",graph]).status,0);
  const run=proof=>crosscheck(gamma,file,graph,undefined,proof);
  const x=await run(f);
  assert.equal(x.status,"sampled",x.error);
  const [counts]=x.explored.induction.replyTotals;
  assert.ok(counts.repeated>0 && counts.positive>0);
  const lines=(p=f,r=x)=>replyTotalLines({currentInduction:p,currentExecutions:r},true);
  assert.match(lines()[0],/Saw.cut::Measured \(Busy → Ready\).*Ready.saved = start.size minus the sum of input.used/);
  assert.match(replyTotalLines({currentInduction:f,currentExecutions:x})[0],
    /sum\(input.used on Saw.cut::Measured \(Busy → Ready\)\)/);
  assert.match(lines()[1],/Generated example .*Busy.remaining .*input.used .*Ready.saved/);
  const tampered=structuredClone(x);
  tampered.explored.induction.replyTotals[0].example.stored++;
  assert.deepEqual(lines(f,tampered),[lines()[0]]);
  // A second invented set of numbers can still satisfy the equation.
  Object.assign(tampered.explored.induction.replyTotals[0].example,
    {opened:37,before:30,amount:3,stored:27});
  assert.deepEqual(lines(f,tampered),[lines()[0]]);
  assert.deepEqual(checkedTotals(f,dir),totals.rows);
  for (const proof of proofs) {
    const path=join(dir,proof.file), original=readFileSync(path);
    writeFileSync(path,"(check-sat)");
    assert.deepEqual(checkedTotals(f,dir),[]);
    writeFileSync(path,original);
  }
  for (const edit of [p=>p.proof.expected.pop(),p=>p.guards.proof.expected.pop(),
    p=>p.assignments.proof.expected.pop(),p=>p.guards.rows.pop(),p=>p.assignments.rows.pop()]) {
    const incomplete=structuredClone(f);
    edit(incomplete);
    assert.deepEqual(lines(incomplete),[]);
    assert.deepEqual(checkedTotals(incomplete,dir),[]);
  }
  assert.deepEqual(lines({...f,status:"contradicted"}),[]);
  assert.deepEqual(lines({...f,proof:{digest:"other"}}),[]);
  assert.deepEqual(lines(f,{...x,program:{digest:"other"}}),[]);
  for (const edit of [row=>row.mode="last",row=>row.amount="saved.requested",
    row=>row.amount="input.serial",row=>row.carrier.Busy="saved.requested"]) {
    const p=structuredClone(f);
    edit(p.replyTotals.rows[0]);
    assert.deepEqual(lines(p),[]);
    p.replyTotals.evidence=refresh(p.replyTotals);
    assert.deepEqual(lines(p),[]);
    assert.deepEqual(checkedTotals(p,dir),[]);
    const bad=await run(p);
    assert.equal(bad.status,"disagreement",bad.error);
    assert.equal(bad.disagreement.reason,"Execution refutes a reply total");
    assert.equal(bad.disagreement.replayed,true);
  }
});

function refresh({evidence,...body}) {
  return hash(JSON.stringify(body));
}

test("a serialized review keeps its example but rejects a proof of a different calculation",t=>{
  const {dir,file}=setup(t),out=join(dir,"review");
  writeFileSync(file,stock);
  const run=invoke(dir,gamma,["review",file,"--brief","--out",out]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const lines=replyTotalLines(e,true,out);
  assert.equal(lines.length,2);
  assert.deepEqual(replyTotalLines(e,true),lines);
  for (const line of lines) assert.ok(run.stdout.includes(line),line);

  const other=setup(t);
  const replacement=other.prove(stock.replace("b.remaining - m.used","size - m.used"),true).replyTotals;
  assert.equal(replacement.rows[0].mode,"last");
  const r=e.currentInduction.replyTotals;
  const script=readFileSync(join(other.dir,replacement.proof.file));
  writeFileSync(join(out,"current",r.proof.file),script);
  r.proof.digest=hash(script);
  r.evidence=refresh(r);
  assert.deepEqual(replyTotalLines(e,true,out),[]);
});

test("a straight-line program has no guard certificate to archive",t=>{
  const {dir,prove}=setup(t);
  const f=prove(stock.replace("if c.length <= n {","").replace("} else { stay Ready(n) }","")
    .replace("requested: c.length","requested: n")
    .replace("if m.used <= b.requested { enter Ready(b.remaining - m.used) }\n      else { enter Unknown }","enter Ready(0)"),true);
  assert.equal(f.guards.checked,0);
  assert.equal(f.guards.proof,undefined);
  const saved=JSON.parse(JSON.stringify(f));
  assert.equal(f.replyTotals.rows.length,2);
  assert.deepEqual(checkedTotals(saved,dir),f.replyTotals.rows);
  assert.deepEqual(checkedTotals(saved),f.replyTotals.rows);
});

test("distinguish the previous amount, the last reading and the sum of estimates",t=>{
  const {prove}=setup(t);
  const laws=src=>checkedTotals(prove(src)).map(r=>[r.mode,r.opening,r.amount]);
  const good=[["sum","start.size","input.used"]];
  const equivalent=stock.replace("if m.used <= b.requested { enter Ready(b.remaining - m.used) }\n      else { enter Unknown }",
    "if m.used > b.requested { enter Unknown } else { let n = b.remaining - m.used enter Ready(n) }");
  assert.notEqual(stock,equivalent);
  assert.deepEqual(laws(equivalent),good);
  assert.deepEqual(laws(stock.replace("b.remaining - m.used","size - m.used")),[["last","start.size","input.used"]]);
  assert.deepEqual(laws(stock.replace("b.remaining - m.used","b.remaining - b.requested")),[["sum","start.size","saved.requested"]]);
  assert.deepEqual(laws(stock.replace("Roll(size: Length)","Roll()").replace("init()","init(size: Length)")),
    [["sum","init.size","input.used"]]);
});

test("init-only values persist in the proof and actual execution history",async t=>{
  const {dir,file,prove}=setup(t);
  const f=prove(stock.replace("Roll(size: Length)","Roll()").replace("init()","init(size: Length)"));
  const graph=join(dir,"model");
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--out",graph]).status,0);
  const x=await crosscheck(gamma,file,graph,undefined,f);
  assert.equal(x.status,"sampled",x.disagreement?.reason??x.error);
  assert.ok(x.explored.induction.replyTotals[0].repeated>0);
});

test("one bad branch, zero-only replies, an open field or a stale projection cannot certify a total",t=>{
  const {file,prove}=setup(t);
  for (const bad of [
    stock.replace("remaining: n","remaining: size"),
    stock.replace("Declined => enter Ready(b.remaining)","Declined => enter Ready(size)"),
    stock.replace("enter Empty(n)","enter Empty(size)"),
    stock.replace("m.used <= b.requested","m.used == 0"),
    stock.replace("enter Ready(b.remaining - m.used)",
      "if m.used == b.requested { enter Ready(size - m.used) } else { enter Ready(b.remaining - m.used) }"),
  ]) {
    assert.notEqual(bad,stock);
    const totals=prove(bad).replyTotals;
    assert.equal(totals.status,"open",totals.error);
    assert.equal(totals.proof,undefined);
  }
  writeFileSync(file,stock);
  const plan=inductionPlan(gamma,file);
  plan.assignments.open++;
  assert.equal(induct(plan).replyTotals.status,"unverified");
  const p=inductionPlan(gamma,file);
  const cut=p.handlers.find(h=>h.event==="Cut");
  delete cut.routes[0].updates["saved.remaining"];
  assert.throws(()=>induct(p),/Decision coverage mismatch/);
});

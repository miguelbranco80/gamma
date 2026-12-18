import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {inductionPlan,induct,sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {checkedBalances} from "../../compiler/bin/model/reply-balances.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {desk,variants,excess} from "./headsets/cases.mjs";

const law={opening:"start.stock",carrier:{Ready:["saved"],Dispensing:["saved.free","saved.reserved"],
  Returning:["saved.before"],Closed:["saved"],Audit:null},changes:[
    {from:"Dispensing",event:"Locker.loan::Dispensed",to:"Ready",sign:-1,field:"input"},
    {from:"Returning",event:"Locker.deposit::Received",to:"Ready",sign:1,field:"input.count"}
  ],capped:true};
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:12000}).trim().split(/\s+/);
function analyze(t,source) {
  const {dir,file}=fixture(t,source);
  const f=sourceFacts(gamma,file,dir);
  assert.equal(f.status,"proved",f.error);
  assert.ok(["open","proved"].includes(f.replyBalances?.status),f.replyBalances?.error);
  return {dir,file,f,rows:checkedBalances(f,dir)};
}

test("prove every change and the joint capacity bound, then attack the certificate",t=>{
  const {dir,file,f,rows}=analyze(t,desk);
  assert.deepEqual(rows,[law]);
  assert.equal(f.replyTotals.status,"open");
  const proof=f.replyBalances.proof;
  assert.deepEqual(proof.expected,["sat","sat","sat","unsat"]);
  for (const p of [proof,f.proof,f.guards.proof,f.assignments.proof]) {
    const path=join(dir,p.file),script=readFileSync(path,"utf8");
    assert.equal(hash(script),p.digest);
    assert.deepEqual(solve(script),p.expected);
    writeFileSync(path,"(check-sat)");
    assert.deepEqual(checkedBalances(f,dir),[]);
    writeFileSync(path,script);
  }
  assert.deepEqual(checkedBalances(f,dir),[law]);
  for (const edit of [x=>x.digest="other",x=>x.guards.checked--,x=>x.assignments.open++,
    x=>x.guards.proof.expected.pop(),x=>x.assignments.proof.expected.pop(),
    x=>x.replyBalances.proof.expected.pop(),x=>x.proof.expected.pop(),x=>x.replyBalances.rows[0].changes.pop()]) {
    const stale=structuredClone(f);
    edit(stale);
    assert.deepEqual(checkedBalances(stale),[]);
  }
  const script=readFileSync(join(dir,proof.file),"utf8");
  const plan=inductionPlan(gamma,file);
  const give=plan.handlers.find(h=>h.event==="Locker.loan::Dispensed");
  const take=plan.handlers.find(h=>h.event==="Locker.deposit::Received");
  const paid=give.routes.find(r=>r.to==="Ready").updates.saved;
  const credit=take.routes.find(r=>r.to==="Ready").updates.saved;
  const free=give.vars["saved.free"],reserve=give.vars["saved.reserved"];
  const before=take.vars["saved.before"],offered=take.vars["saved.offered"],count=take.vars["input.count"];
  const debit="(= "+paid+" (- (+ "+free+" "+reserve+") "+give.vars.input+"))";
  const deposit="(= "+credit+" (+ "+before+" "+count+"))";
  const pair="(<= (+ "+before+" "+offered+") "+take.vars["start.stock"]+")";
  for (const [old,other] of [
    [debit,debit.replace(give.vars.input,reserve)],
    [debit,"(= "+paid+" (- "+free+" "+give.vars.input+"))"],
    [deposit,deposit.replace(count,offered)],
    [deposit,deposit.replace("(+","(-")],
    [pair,"true"]
  ]) {
    assert.ok(script.includes(old),old);
    assert.deepEqual(solve(script.replaceAll(old,other)),["sat","sat","sat","sat"]);
  }
});

test("distinguish two successful but different calculations, an open balance and an open capacity",t=>{
  assert.equal(new Set(Object.values(variants)).size,10);
  for (const [name,text] of Object.entries(variants)) {
    if (name==="desk") continue;
    const {rows,f}=analyze(t,text);
    const expected=structuredClone(law);
    if (name==="asked") expected.changes[0].field="saved.reserved";
    else if (name==="offered") expected.changes[1].field="saved.offered";
    else if (name==="empty") expected.carrier.Returning=[];
    else {
      assert.equal(f.replyBalances.status,"open",name);
      assert.equal(f.replyBalances.proof,undefined,name);
      continue;
    }
    assert.deepEqual(rows,[expected],name);
  }
  for (const source of [excess,desk.replace("r.units <= stock - n","r.units <= stock - n + 1")])
    assert.deepEqual(analyze(t,source).rows,[{...law,capped:false}]);
  const init=desk.replace("Desk(stock: Batch)","Desk()").replace("init()","init(stock: Batch)")
    .replace("r.units <= stock - n","r.units <= 32 - n");
  assert.deepEqual(analyze(t,init).rows,[{...law,opening:"init.stock",capped:false}]);
});

test("an unproved zero, a zero-only update or an unchecked branch cannot supply a balance",t=>{
  for (const bad of [
    variants.empty.replace("n == 0","n <= 1"),
    desk.replace("m.count <= r.offered","m.count == 0"),
    desk.replace("k <= d.reserved","k == 0"),
    desk.replace("on Close => enter Closed(n)","on Close => enter Closed(stock)")
  ]) assert.equal(analyze(t,bad).f.replyBalances.status,"open");
  const {file}=fixture(t,desk);
  const p=inductionPlan(gamma,file);
  p.assignments.open++;
  assert.equal(induct(p).replyBalances.status,"unverified");
  const stale=inductionPlan(gamma,file);
  stale.handlers.find(h=>h.event==="Take").routes.pop();
  assert.throws(()=>induct(stale),/Decision coverage mismatch/);
});

test("a positive example cannot use a reservation that state induction excludes",async t=>{
  const unit=desk.replace("t.units <= n","t.units == 1 && t.units <= n")
    .replace("r.units <= stock - n","r.units == 1 && r.units <= stock - n");
  assert.deepEqual(analyze(t,unit).rows,[law]);
  for (const source of [
    unit.replace("k <= d.reserved","k < d.reserved"),
    unit.replace("m.count <= r.offered","m.count < r.offered")
  ]) assert.equal(analyze(t,source).f.replyBalances.status,"open");

  // Both reply handlers still commit to Ready, but only on zero.
  const zero=unit.replace("k <= d.reserved","k < d.reserved")
    .replace(" && r.units <= stock - n","")
    .replace("m.count <= r.offered","m.count < r.offered && m.count <= stock - r.before");
  const {file,f}=analyze(t,zero);
  assert.equal(f.replyBalances.status,"open");
  for (const [tag,field] of [["Dispensing","reserved"],["Returning","offered"]])
    assert.ok(f.states.find(s=>s.tag===tag).facts.some(x=>x.a==="saved."+field && x.op==="<=" && x.b===1));

  const {bindings:{deskMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    for (const take of [true,false]) for (let k=0;k<=32;k++) {
      const id=(take?"take":"return")+k;
      db.createInstance(m,id,{stock:5});
      assert.equal(db.dispatchEvent(m,id,{kind:take?"Take":"Return",payload:{units:1}}).accepted,true);
      const [cmd]=db.claimPendingOutbox(id,0,m.protocol.command);
      assert.deepEqual(cmd.payload,{units:1});
      const reply={kind:take?"Locker.loan::Dispensed":"Locker.deposit::Received",
        attemptId:cmd.attemptId,claimGen:cmd.claimGen,payload:take?k:{count:k,available:1}};
      assert.equal(db.dispatchEvent(m,id,reply).accepted,true);
      assert.deepEqual(db.getState(id).state,k?{tag:"Audit"}:{tag:"Ready",value:5});
    }
  } finally {db.close();}
});

test("a refreshed export cannot transplant a different accounting rule or certificate",t=>{
  const {f,dir}=analyze(t,desk);
  const other=analyze(t,variants.asked);
  function refresh(r) {
    const {evidence,...body}=r;
    r.evidence=hash(JSON.stringify(body));
  }
  const copy=structuredClone(f);
  copy.replyBalances.rows=other.rows;
  refresh(copy.replyBalances);
  assert.deepEqual(checkedBalances(copy),[]);
  assert.deepEqual(checkedBalances(copy,dir),[]);

  // Now keep the law, but supply a real proof of a different law.
  const p=f.replyBalances.proof;
  const script=readFileSync(join(other.dir,other.f.replyBalances.proof.file));
  writeFileSync(join(dir,p.file),script);
  p.digest=hash(script);
  refresh(f.replyBalances);
  assert.deepEqual(checkedBalances(f,dir),[]);
});

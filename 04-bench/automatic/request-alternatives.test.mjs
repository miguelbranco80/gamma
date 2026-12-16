import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError,ContractError,SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { guardedExpressions,priorChecks } from "../../compiler/bin/model/guarded-expressions.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=`module Estimate
version 1
type Count = Int where self >= 0 && self <= 8
external Desk {
  send readonly check(lhs: Count, rhs: Count, timeout: Duration) -> Quote(Count) | TimedOut
}
states v1 { Waiting terminal Done(Int) }
machine Estimate(units: Count, swap: Bool) uses Desk {
  init() => {
    if swap {
      send Desk.check(1, units, timeout: 3s)
      enter Waiting
    } else {
      send Desk.check(units, 2, timeout: 3s)
      enter Waiting
    }
  }
  state Waiting {
    on Desk.check::Quote(rate) => enter Done(42 / (units - rate))
    on Desk.check::TimedOut => enter Done(0)
  }
}
contract {
  enforce different on Desk.check::Quote(a, b, n) => n != a && n != b
}`;

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-senders-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return async (text,mutate)=>{
    writeFileSync(join(dir,"test.gamma"),text);
    const file=join(dir,"test.gamma"),p=await enforcedProgram(bin,file);
    const plan=inductionPlan(bin,file,p.info.digest),gaps=new Set();
    mutate?.(plan);
    const prior=await priorChecks(bin,file,plan,p,gaps);
    assert.deepEqual([...gaps],[]);
    // Ask about exactly the final division, independent of any site selection.
    const handler=plan.handlers.findIndex(h=>h.event==="Desk.check::Quote");
    const h=plan.handlers[handler],index=h.sites.findIndex(s=>s.label==="Done");
    const {label,line}=h.sites[index];
    const out=mkdtempSync(join(dir,"case-"));
    const r=guardedExpressions(prior,[{handler,index,label,line,from:h.from,event:h.event}],out);
    const script=join(out,r.proof.file);
    assert.equal(hash(readFileSync(script)),r.proof.digest);
    assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/),r.proof.expected);
    assert.equal(r.proof.expected[0],"sat");
    return {machine:p.machine,requests:r.replies.sites[0].requests,status:r.checks[0].status};
  };
}

const reply=(db,m,id,claim,payload,tag="Quote")=>db.dispatchEvent(m,id,{
  kind:"Desk.check::"+tag,attemptId:claim.attemptId,claimGen:claim.claimGen,
  ...(tag==="Quote"?{payload}:{}),
});

test("each request is one pair of values from one send, including the other branch",async t=>{
  const check=setup(t);
  const pairs=["1, units","units, 2","units, units","3, 4"];
  const commands=[u=>[1,u],u=>[u,2],u=>[u,u],()=>[3,4]];
  let proved=0,failed=0,accepted=0,refused=0;
  for (const [first,a] of pairs.entries()) for (const [second,b] of pairs.entries()) {
    // Use separate placeholders so one replacement cannot change the other.
    const text=source.replace("1, units, timeout","LEFT, timeout")
      .replace("units, 2, timeout",b+", timeout").replace("LEFT, timeout",a+", timeout");
    const {machine:m,requests,status}=await check(text);
    assert.deepEqual(requests.map(s=>s.linked),Array(2).fill(["request.lhs","request.rhs"]));
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"sender",nowMs:()=>0});
    let unsafe=false;
    try {
      for (const swap of [false,true]) for (let units=0;units<=8;units++) for (let rate=0;rate<=8;rate++) {
        const id=[swap,units,rate].join("-");
        db.createInstance(m,id,{units,swap});
        const [row]=db.claimPendingOutbox(id,0,m.protocol.command);
        const [lhs,rhs]=commands[swap?first:second](units);
        assert.deepEqual(row.payload,{lhs,rhs});
        const deliver=()=>reply(db,m,id,row,rate);
        if (rate===lhs || rate===rhs) {
          assert.throws(deliver,ContractError);
          refused++;
        } else if (rate===units) {
          assert.throws(deliver,ArithmeticError);
          failed++;
          unsafe=true;
        } else {
          assert.deepEqual(deliver().state,{tag:"Done",value:Math.trunc(42/(units-rate))});
          accepted++;
        }
      }
    } finally {db.close();}
    assert.equal(status,unsafe?"open":"proved",a+" or "+b);
    if (!unsafe) proved++;
  }
  // Each pair runs on eight branches. Per branch the pairs block
  // 17, 17, 9 and 18 assignments respectively. Only (3,4) admits
  // equal order and rate, at each of the seven remaining quantities.
  assert.deepEqual({proved,failed,accepted,refused},{proved:9,failed:56,accepted:2048,refused:488});
});

const send="send Desk.check(units, 2, timeout: 3s)";
const alternate="send Desk.check(3, 4, timeout: 3s)";
const one=source.replace(/    if swap [\s\S]*?\n    \}\n(?=  \})/,"    "+send+"\n    enter Waiting\n");
const timed="on Desk.check::TimedOut => enter Done(0)";
const again=one.replace(timed,"on Desk.check::TimedOut => { "+send+" enter Waiting }");

test("a retry or an overlapping request can supply the reply even when the first request cannot",async t=>{
  const check=setup(t);
  assert.equal((await check(again)).status,"proved");
  for (const first of [true,false]) for (const overlap of [true,false]) {
    const [a,b]=first?[alternate,send]:[send,alternate];
    const text=overlap ? one.replace(send,a+"\n    "+b)
      : one.replace(send,a).replace(timed,"on Desk.check::TimedOut => { "+b+" enter Waiting }");
    const {machine:m,status,requests}=await check(text);
    assert.equal(status,"open");
    assert.deepEqual(requests.map(r=>r.from),[null,overlap?null:"Waiting"]);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"retry",nowMs:()=>0});
    try {
      const claim=()=>db.claimPendingOutbox("item",0,m.protocol.command);
      db.createInstance(m,"item",{units:1,swap:true});
      let active=claim();
      assert.equal(active.length,overlap?2:1);
      if (!overlap && !first) {
        assert.equal(reply(db,m,"item",active[0],undefined,"TimedOut").accepted,true);
        active=claim();
      }
      const other=active.find(r=>r.payload.lhs===3);
      assert.ok(other);
      if (overlap)
        assert.throws(()=>reply(db,m,"item",active.find(r=>r!==other),1),ContractError);
      assert.throws(()=>reply(db,m,"item",other,1),ArithmeticError);
      assert.equal(db.ownsClaim(other),true);
      assert.equal(db.getState("item").state.tag,"Waiting");
    } finally {db.close();}
  }
});

test("a handler can issue a new command whose reply runs the same handler with a different input",async t=>{
  const check=setup(t);
  const text=one.replace("=> enter Done(42 / (units - rate))",`=> {
      if rate == 5 {
        send Desk.check(rate, 4, timeout: 3s)
        enter Waiting
      } else { enter Done(42 / (units - rate)) }
    }`);
  const {machine:m,status,requests}=await check(text);
  assert.deepEqual(requests.map(r=>r.event),[null,"Desk.check::Quote"]);
  assert.equal(status,"open");
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"loops",nowMs:()=>0});
  try {
    db.createInstance(m,"item",{units:1,swap:false});
    const claim=()=>db.claimPendingOutbox("item",0,m.protocol.command)[0];
    const original=claim();
    assert.deepEqual(original.payload,{lhs:1,rhs:2});
    assert.equal(reply(db,m,"item",original,5).accepted,true);
    const next=claim();
    assert.deepEqual(next.payload,{lhs:5,rhs:4});
    assert.throws(()=>reply(db,m,"item",next,1),ArithmeticError);
    assert.equal(db.ownsClaim(next),true);
  } finally {db.close();}
});

test("loss of one field or overflow of the send budget leaves a possibility open",async t=>{
  const check=setup(t);
  assert.equal((await check(source)).status,"proved");
  const incomplete=await check(source,plan=>{
    delete plan.handlers[0].routes[0].sends[0].fields["sent.rhs"];
  });
  assert.equal(incomplete.status,"open");
  assert.deepEqual(incomplete.requests[0].linked,["request.lhs"]);
  for (const edit of [
    plan=>plan.gaps.push("unresolved sender"),
    plan=>{
      const route=plan.handlers[0].routes[1];
      route.sends=Array(128).fill(route.sends[0]);
    },
  ]) {
    const fallback=await check(source,edit);
    assert.equal(fallback.requests,undefined);
    assert.equal(fallback.status,"open");
  }
});

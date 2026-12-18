// Independent device schedules. Compile the app and record each SQLite
// trace before reading any candidate law. The oracle uses neither the
// decision model nor generated proof terms.
import assert from "node:assert/strict";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import {SqliteGammaStore} from "../../../runtime/src/index.ts";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {checkedBalances} from "../../../compiler/bin/model/reply-balances.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {desk,variants} from "./cases.mjs";

const stock=10;
const take=(units,reply)=>({kind:"Take",units,reply});
const give=(units,reply,available)=>({kind:"Return",units,reply,available});
const scripts={
  cycle:[take(6,6),give(4,4,8),take(8,8),give(10,10,10),take(10,10)],
  partial:[take(6,2),give(2,1,9),take(9,9)],
  empty:[take(10,10),give(6,4,4),take(4,4)],
  refuse:[take(3,3),take(4,"Refused")],
  lostA:[take(3,3),give(1,1,8)],
  lostB:[take(4,4),give(1,1,8)],
  repeated:[take(4,4),take(2,2)],
  closing:[take(4,4),{...give(2,1,7),close:true}],
  uncertain:[take(4,4),give(2,"UncertainCrash")],
  alarm:[take(4,4),take(2,"TimedOut")],
  over:[take(3,4)]
};
const expected={
  desk:[],empty:[],lost:["lostB"],stale:["lostB"],asked:["partial"],offered:["partial","empty","closing"],
  refused:["refuse"],half:["lostB"],double:["cycle","partial","empty","lostA","lostB","closing"],
  restore:["cycle","partial","empty","refuse","repeated"]
};

function inspect(file,trace,final) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const rows=db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    const claims=trace.filter(x=>x.claim).map(x=>x.claim);
    assert.equal(rows.length,claims.length);
    for (const [i,row] of rows.entries()) {
      assert.deepEqual([row.instance_id,row.attempt_id,row.claim_gen,row.status,row.readonly,row.timeout_ms],
        ["desk",i+1,1,"Settled",0,60000]);
      assert.deepEqual([row.kind,JSON.parse(row.payload_json)],[claims[i].kind,claims[i].payload]);
    }
    const row=db.prepare("SELECT state_json, context_json FROM envelopes WHERE id = 'desk'").get();
    assert.deepEqual(JSON.parse(row.context_json),{stock});
    assert.deepEqual(JSON.parse(row.state_json),final);
  } finally {db.close();}
}

function run({deskMachine:m,deskViews:v},dir,name,steps) {
  const dbPath=join(dir,name+".sqlite"),id="desk",trace=[];
  let boots=0,seq=0,debited=0,credited=0,actual=stock,final;
  const open=()=>new SqliteGammaStore({dbPath,bootId:"boot"+ ++boots,nowMs:()=>0});
  let db=open();
  const reopen=()=>{db.close();db=open();};
  const read=()=>v.v1(db.getState(id).state).available;
  try {
    db.createInstance(m,id,{stock});
    assert.equal(read().value,stock);
    for (const {kind,units,reply,available,close,measured=reply} of steps) {
      const before=read().value;
      db.dispatchEvent(m,id,{kind,payload:{units},eventId:"e"+ ++seq});
      if (close) db.dispatchEvent(m,id,{kind:"Close",eventId:"e"+ ++seq});
      reopen();
      const pending=db.getState(id).state;
      const [claim,...others]=db.claimPendingOutbox(id,0,m.protocol.command);
      assert.equal(others.length,0);
      if (!claim) {
        // A declined return leaves Close free to run immediately.
        assert.deepEqual(pending,{tag:close?"Closed":"Ready",value:before});
        trace.push({before,after:read().value});
        continue;
      }
      const loan=kind==="Take",numeric=typeof reply==="number";
      assert.equal(read().tag,"None");
      assert.equal(claim.kind,loan?"Locker.loan":"Locker.deposit");
      assert.deepEqual(claim.payload,{units});
      const tag=numeric?loan?"Dispensed":"Received":reply;
      const payload=numeric?loan?reply:{count:reply,available}:undefined;
      const event={kind:claim.kind+"::"+tag,payload,attemptId:claim.attemptId,claimGen:claim.claimGen};
      assert.equal(db.dispatchEvent(m,id,event).accepted,true);
      reopen();
      const after=read().value??null;
      if (after!==null && numeric) {
        if (loan) debited+=reply;
        else credited+=reply;
        actual+=loan?-measured:measured;
      }
      trace.push({before,pending,claim,event,after,target:stock+credited-debited,actual});
      if (after===null) break;
    }
    final=db.getState(id).state;
  } finally {db.close();}
  inspect(dbPath,trace,final);
  const mismatch=trace.some(x=>x.after!==null && (x.after>stock || x.after!==(x.target??x.before)));
  return {trace,debited,credited,reopens:boots-1,final,mismatch};
}

// Reconstruct what each claim in the proof would predict for those
// traces. The test separately knows which field the customer expects.
const get=(vars,k)=>k.split(".").reduce((v,key)=>v[key],vars);
function check(law,cases) {
  const issues=[];
  let waits=0,changes=0;
  for (const [name,{trace}] of Object.entries(cases)) {
    let balance=stock;
    for (const x of trace) {
      if (x.before!==balance) issues.push(name);
      if (!x.pending) continue;
      const vars={saved:x.pending.value,input:x.event.payload,start:{stock}};
      waits++;
      const held=law.carrier[x.pending.tag].reduce((n,k)=>n+get(vars,k),0);
      if (held!==balance) issues.push(name);
      if (x.after===null) break;
      const update=law.changes.find(c=>c.from===x.pending.tag && c.event===x.event.kind && c.to==="Ready");
      if (update) {
        changes++;
        balance+=update.sign*get(vars,update.field);
      }
      if (balance!==x.after || balance<0 || (law.capped && balance>stock)) issues.push(name);
    }
  }
  return {waits,changes,issues};
}

test("110 independent SQLite histories distinguish physical and arithmetic obligations",async t=>{
  const traces={},laws={};
  let reopens=0,waits=0,changes=0;
  for (const [name,source] of Object.entries(variants)) {
    const {file,dir}=fixture(t,source);
    const {bindings,digest}=await compile(gamma,file);
    const cases=traces[name]=Object.fromEntries(Object.entries(scripts).map(([s,steps])=>[s,run(bindings,dir,s,steps)]));
    assert.deepEqual(Object.keys(cases).filter(s=>cases[s].mismatch),expected[name],name);
    reopens+=Object.values(cases).reduce((n,x)=>n+x.reopens,0);
    const f=sourceFacts(gamma,file,dir);
    assert.equal(f.digest,digest);
    const rows=checkedBalances(f,dir);
    if (!rows.length) {
      assert.equal(f.replyBalances.status,"open");
      continue;
    }
    assert.equal(rows.length,1);
    laws[name]=rows[0];
    const result=check(rows[0],cases);
    assert.deepEqual(result.issues,[],name);
    assert.deepEqual([result.waits,result.changes],{
      desk:[26,22],empty:[16,13],asked:[25,21],offered:[26,22]
    }[name],name);
    waits+=result.waits;
    changes+=result.changes;
  }
  assert.deepEqual(Object.keys(laws),["desk","empty","asked","offered"]);
  assert.deepEqual({reopens,waits,changes},{reopens:505,waits:93,changes:78});
  const {cycle,partial,closing,uncertain,alarm,over}=traces.desk;
  assert.deepEqual([cycle.debited,cycle.credited],[24,14]);
  assert.deepEqual(partial.trace.map(x=>x.after),[8,9,0]);
  assert.deepEqual(closing.final,{tag:"Closed",value:7});
  for (const {final} of [uncertain,alarm,over]) assert.deepEqual(final,{tag:"Audit"});
  const [a,b]=[traces.lost.lostA.trace[1],traces.lost.lostB.trace[1]];
  assert.deepEqual([a.pending,a.claim,a.event],[b.pending,b.claim,b.event]);
  assert.deepEqual([a.after,b.after,a.target,b.target],[8,8,8,7]);
  for (const edit of [
    x=>x.changes[0].field="saved.reserved",x=>x.changes[1].field="saved.offered",x=>x.changes[0].sign=1,
    x=>x.carrier.Dispensing=["saved.free"],x=>x.carrier.Returning=[]
  ]) {
    const bad=structuredClone(laws.desk);
    edit(bad);
    assert.ok(check(bad,traces.desk).issues.length);
  }
  assert.ok(check(laws.empty,traces.lost).issues.includes("lostB"));
});

test("a dishonest counter can preserve the proved calculation",async t=>{
  const {file,dir}=fixture(t,desk);
  const {bindings,digest}=await compile(gamma,file);
  const takeMore=run(bindings,dir,"debit",[{...take(6,6),measured:2}]);
  const giveLess=run(bindings,dir,"credit",[take(6,6),{...give(3,3,7),measured:1}]);
  const f=sourceFacts(gamma,file,dir);
  assert.equal(f.digest,digest);
  const [law]=checkedBalances(f,dir);
  for (const [case_,stored,physical] of [[takeMore,4,8],[giveLess,7,5]]) {
    assert.deepEqual(check(law,{case_}).issues,[]);
    const x=case_.trace.at(-1);
    assert.deepEqual([x.after,x.target,x.actual],[stored,stored,physical]);
  }
});

test("the arithmetic can hold even when eleven are available from ten at opening",async t=>{
  const {file,dir}=fixture(t,desk.replace("r.units <= stock - n","r.units <= 32 - n"));
  const {bindings,digest}=await compile(gamma,file);
  const over=run(bindings,dir,"eleven",[give(1,1,11)]);
  assert.equal(over.final.value,11);
  const f=sourceFacts(gamma,file,dir);
  assert.equal(f.digest,digest);
  const [law]=checkedBalances(f,dir);
  assert.equal(law.capped,false);
  assert.deepEqual(check(law,{over}).issues,[]);
  assert.deepEqual(check({...law,capped:true},{over}).issues,["over"]);
});

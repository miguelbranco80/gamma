// Check the historical exchange questions from source. For newly inserted
// inputs rerun each side using store operations with our own session,
// scheduling, timing and outbox checks. All service replies are simulated.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {isDeepStrictEqual as eq} from "node:util";
import {SqliteGammaStore} from "@gamma/runtime";
import {hash} from "../../compiler/bin/model/load.mjs";
import {program} from "../../compiler/bin/model/upgrade-store.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {exchanges} from "../../compiler/bin/model/exchanges.mjs";

const dir=process.argv[2];
assert(dir,"Pass a directory produced by history.mjs plan and single");
const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const manifest=JSON.parse(readFileSync(join(dir,"manifest.json")));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const sum={files:0,reports:0,rows:0,confirmed:0,paired:0,excluded:0,open:0,earlierExclusions:0,fields:{},
  inserted:0,pairs:0,sides:0,starts:0,caller:0,replies:0,firings:0,claims:0,cancelled:0};
function replay(machine,group,side) {
 const {anchor,answer,inputs,request,write,others}=side;
 assert.equal(answer.kind,group.event); assert.deepEqual(inputs[anchor].event,answer);
 let now=0; const db=new SqliteGammaStore({dbPath:':memory:',bootId:'oracle-replay',nowMs:()=>now});
 const id='sample';
 const claims=new Map(), settled=new Set();
 function claim(){
  for(const c of db.claimPendingOutbox(id,now,machine.protocol.command)){
   assert.ok(!claims.has(c.attemptId));
   claims.set(c.attemptId,{...c,atMs:now});sum.claims++;
  }
 }
 try{
  const saved=db.db.prepare('SELECT kind,status,claim_gen,timeout_ms,safe_until_ms,payload_json FROM outbox WHERE instance_id=? AND attempt_id=?');
  db.createInstance(machine,id,inputs[0].init); sum.starts++;
  for(const [i,{atMs,event}] of inputs.entries()){
   if(!event) continue;
   assert.ok(atMs>=now);
   if(i===inputs.length-1)assert.equal(saved.get(id,write.attemptId),undefined);
   if(event.attemptId)claim();
   now=atMs;
   if(event.attemptId){
    const c=claims.get(event.attemptId);assert.ok(c);
    assert.ok(!settled.has(c.attemptId));settled.add(c.attemptId);
    assert.equal(c.kind,event.kind.split('::')[0]);assert.equal(c.claimGen,event.claimGen);
    assert.ok(now-c.atMs<c.timeoutMs);assert.equal(saved.get(id,c.attemptId).status,'Dispatched');sum.replies++;
   }else if(event.timerId){
    const [due]=db.findDueTimers(id,now);assert.deepEqual([due.name,due.timerId,due.dueAtMs],[event.kind,event.timerId,event.payload.at]);sum.firings++;
   }else sum.caller++;
   const result=db.dispatchEvent(machine,id,event); assert.ok(result.accepted&&!result.duplicate&&!result.deferred);
  }
  claim();
  const expected=[request,write,...others].filter(Boolean).sort((a,b)=>a.attemptId-b.attemptId);
  assert.deepEqual([...claims.values()].sort((a,b)=>a.attemptId-b.attemptId),expected);
  for(const c of expected){
   const row=saved.get(id,c.attemptId);
   assert.equal(c.kind,row.kind);assert.deepEqual(c.payload,JSON.parse(row.payload_json));assert.equal(c.claimGen,row.claim_gen);assert.equal(c.timeoutMs,row.timeout_ms);assert.equal(c.safeUntilMs,row.safe_until_ms);
   const status=c===write?'Dispatched':settled.has(c.attemptId)?'Settled':'Cancelled';
   assert.equal(row.status,status);
   if(status==='Cancelled')sum.cancelled++;
  }
  assert.equal(write.kind,group.operation); if(request)assert.equal(answer.attemptId,request.attemptId);
  sum.sides++;
 }finally{db.close();}
}
const path=(obj,key)=>key.split('.').reduce((v,k)=>v?.[k],obj);

for (const {app,id,sourceSHA256,group} of manifest) {
  if (group==="static") continue;
  const file=join(dir,"single",app,id,"app.gamma");
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  sum.files++;
  const source=inductionPlan(gamma,file,undefined,{exchange:true});
  if (!source.handlers.some(h=>h.routes.some(r=>r.sends.some(s=>s.kind==="write")))) continue;
  const {digest}=source;
  let report=await exchanges(gamma,file,digest);
  if (!report) continue;
  const known=r=>!!(r.pairs?.length||r.example);
  if (report.rows?.some(r=>!known(r) && r.reachability!=="excluded")) {
    const hints=await remoteRules(gamma,file,digest);
    report=await exchanges(gamma,file,digest,undefined,{remoteRules:hints});
  }
  assert.ok(["analyzed","no-replay"].includes(report.status),file+" "+(report.error??report.status));
  sum.reports++;
  let machine;
  for (const row of report.rows) {
    sum.rows++;
    if (known(row)) sum.confirmed++;
    else if (row.reachability==="excluded") sum.excluded++;
    else sum.open++;
    if (row.pairs?.length) sum.paired++;
    if (row.earlierWrite?.status==="excluded") sum.earlierExclusions++;
    for (const f of row.fields) sum.fields[f.status]=(sum.fields[f.status]??0)+1;
    if (!row.insertedInput) continue;
    sum.inserted++;
    machine??=(await program(gamma,file)).machine;
    for (const {before:a,after:b,changed} of row.pairs??[]) {
      assert.deepEqual(a.request?.payload,b.request?.payload);
      assert.deepEqual(a.answer.payload,b.answer.payload);
      assert.notDeepEqual(a.write.payload,b.write.payload);
      sum.pairs++;
      for (const key of changed) assert.notDeepEqual(path(a.write.payload,key),path(b.write.payload,key));
      for (const f of row.fields) {
        if (f.determinedBy==="exchange" || (f.determinedBy==="sameStart" && eq(a.inputs[0],b.inputs[0])))
          assert.deepEqual(path(a.write.payload,f.name),path(b.write.payload,f.name));
      }
      for (const run of [a,b]) replay(machine,row,run);
    }
  }
}
assert.equal(sum.files,189);
assert.equal(sum.rows,sum.confirmed+sum.excluded+sum.open);
assert.equal(sum.sides,2*sum.pairs);
console.log(sum);

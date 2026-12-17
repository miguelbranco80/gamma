import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {pathToFileURL} from "node:url";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules,checkedRules,replayEvent} from "../../compiler/bin/model/event-replay.mjs";
import {eventJobs,eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {decideEarly} from "../../compiler/bin/model/early-input-run.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=x=>readFileSync(resolve(import.meta.dirname,"..",x),"utf8");
const original=read("wildlife/crossing.gamma");
const edits=JSON.parse(read("wildlife/edits.json"));

async function fixture(t,source=original) {
  const d=mkdtempSync(join(tmpdir(),"gamma-rules-"));
  t.after(()=>rmSync(d,{recursive:true,force:true}));
  const file=join(d,"main.gamma");
  writeFileSync(file,source);
  const plan=inductionPlan(bin,file);
  const report=await eventRules(bin,file,plan.digest,d);
  const rows=checkedRules(report,plan.digest), text=eventRuleLines(report,plan.digest).join("\n");
  async function build() {
    const out=join(d,"model.ts");
    execFileSync(bin,["build",file,out,"--local"]);
    return import(pathToFileURL(out));
  }
  return {d,file,plan,report,rows,text,build};
}

// Compute the expected command from the field brief. Check the compiler's
// rules against this answer AND against the actual SQLite outbox.
function apply(rows,state,event,vars) {
  const {claim}=rows.find(r=>r.state===state && r.event===event);
  const all=claim.cells.filter(c=>!c.condition || matchesCondition(c.condition,vars));
  assert.equal(all.length,1);
  const [c]=all;
  assert.deepEqual(c.unknown,[]);
  return {to:c.to,entry:c.entered,operation:c.queue?.operation,
    fields:Object.fromEntries(c.values.map(({field,value})=>[field,valueAt(value,vars)]))};
}

function queued(client,key) {
  return client.store.db.prepare("SELECT kind,payload_json,safe_until_ms,timeout_ms FROM outbox WHERE instance_id=? ORDER BY attempt_id")
    .all(key).map(r=>[r.kind,JSON.parse(r.payload_json),r.safe_until_ms,r.timeout_ms]);
}
const start={station:"Birch",episode:"April"};
const base=101;

test("opposite beams, weaker readings, the wrong station and both clock boundaries",async t=>{
  const {build,rows,text}=await fixture(t);
  assert.deepEqual(rows.map(r=>[r.event,r.examples.length,r.complete]),[["Beam",2,true],["Beam",3,true],["Gap",2,true]]);
  assert.match(text,/input\.station = start\.station and input\.strength ≥ 60 → enter Tracking/);
  assert.doesNotMatch(text,/strength > 3 |strength > 60 /);
  assert.match(text,/next\.pair_by = now \+ 4s · next\.shoot_by = now \+ 6s/);
  assert.match(text,/now < saved\.pair_by.*input\.west ≠ saved\.west/);
  assert.match(text,/direction = "east" if saved\.west, else "west"/);
  const {createCrossing}=await build();
  let now=base,index=0;
  const calls=[];
  const client=createCrossing({db:":memory:",nowMs:()=>now,
    externals:{Camera:{async take({shot}){calls.push(shot);return {tag:"Saved",value:"X"};}}}});
  try {
    for (const station of ["Birch","Ash"]) for (const strength of [59,60,89,90]) for (const west of [true,false]) {
      const key="first-"+(++index), input={station,strength,west};
      client.create(key,start);
      client.beam(key,input);
      const row=apply(rows,"Waiting","Beam",{input,now,start});
      const accept=station==="Birch" && strength>=60;
      assert.equal(row.to,accept?"Tracking":"Waiting");
      assert.equal(row.entry,accept);
      assert.deepEqual(row.fields,accept?{"saved.pair_by":4101,"saved.shoot_by":6101,
        "saved.strength":strength,"saved.west":west}:{});
      assert.equal(client.get(key).state.tag,row.to);
      assert.deepEqual(queued(client,key),[]);
    }
    for (const station of ["Birch","Ash"]) for (const first of [true,false]) for (const west of [true,false])
      for (const strength of [59,60,91]) for (const offset of [0,3999,4000,6000]) {
        const key="second-"+(++index),input={station,strength,west};
        now=base;
        client.create(key,start);
        client.beam(key,{station:"Birch",strength:71,west:first});
        now+=offset;
        const row=apply(rows,"Tracking","Beam",{now,start,input,saved:client.get(key).state.value});
        client.beam(key,input);
        const fires=station==="Birch" && first!==west && strength>=60 && offset<4000;
        assert.equal(row.to,fires?"Queued":"Tracking");
        assert.equal(row.entry,fires);
        assert.equal(client.get(key).state.tag,row.to);
        const shot={...start,direction:first?"east":"west",frames:3};
        assert.deepEqual(queued(client,key),fires?[["Camera.take",{shot},6101,3000]]:[]);
        if (fires) assert.deepEqual(row.fields,{"sent.shot.episode":"April","sent.shot.station":"Birch",
          "sent.shot.direction":shot.direction,"sent.shot.frames":3,timeout:3000,safeUntil:6101});
      }
    for (const strength of [60,89,90,100]) for (const offset of [4000,5999,6000,6001]) {
      const key="alarm-"+(++index);
      now=base;
      client.create(key,start);
      client.beam(key,{station:"Birch",strength,west:false});
      now+=offset;
      const row=apply(rows,"Tracking","Gap",{now,start,saved:client.get(key).state.value});
      const at=calls.length;
      await client.runner.pump(key);
      const fires=strength>=90 && offset<6000;
      assert.equal(row.to,fires?"Queued":"Missed");
      const shot={...start,direction:"unknown",frames:1};
      assert.deepEqual(calls.slice(at),fires?[shot]:[]);
      assert.deepEqual(queued(client,key),fires?[["Camera.take",{shot},6101,3000]]:[]);
      assert.equal(client.get(key).state.tag,fires?"Saved":"Missed");
    }
    assert.equal(index,128);
  } finally { await client.close(); }
});

test("the same Review tag follows two different counts, an elapsed deadline beats both",async t=>{
  const {rows,build}=await fixture(t,read("auto-holdout/fresh/warehouse/app.gamma"));
  assert.deepEqual(rows.map(r=>[r.event,r.claim.cells.length,r.complete]),[["Count",2,true],["Count",4,true]]);
  const {createStocktake}=await build();
  let now=0, n=0;
  const client=createStocktake({db:":memory:",nowMs:()=>now,
    externals:{Inventory:{async post(){throw Error("Only checking the queue");}}}});
  const ctx={bin:"South",sheet:"Day 9"};
  try {
    for (const at of [0,299999,300000,300001]) for (const bin of ["South","North"])
      for (const badge of ["a","b"]) for (const units of [0,8,9]) {
        const id="day-"+(++n);
        now=0;
        client.create(id,ctx);
        client.count(id,{bin:"South",badge:"a",units:8});
        const input={bin,badge,units};
        now=at;
        const row=apply(rows,"Matching","Count",{now,start:ctx,input,saved:client.get(id).state.value});
        client.count(id,input);
        const tag=at>=300000?"Review":bin==="North" || badge==="a"?"Matching":units!==8?"Review":"Posting";
        assert.equal(client.get(id).state.tag,tag);
        assert.equal(row.to,tag);
        assert.deepEqual(queued(client,id),tag==="Posting"?[["Inventory.post",{...ctx,units:8},null,2000]]:[]);
        if (tag==="Posting") assert.deepEqual(row.fields,
          {saved:8,"sent.sheet":ctx.sheet,"sent.bin":ctx.bin,"sent.units":8,timeout:2000});
      }
    assert.equal(n,48);
  } finally { await client.close(); }
});

test("one-line field, clock, eligibility and alarm edits have distinct rules",async t=>{
  const base=await fixture(t);
  for (const [key,pattern] of [
    ["r05bce8ef",/alarm Gap[^]*shot\.frames = 3/],
    ["r39456885",/direction = "west" if saved\.west, else "east"/],
    ["r9273ba63",/now ≤ saved\.pair_by/],
    ["r703d4431",/saved\.strength > 90/],
    ["r69a748a0",/Arm Gap in 5s/],
    ["r279c6511",/safe_until = now \+ 6s/],
    ["r28308b21",/safe_until = saved\.pair_by/],
    ["rfcc4f8fb",/Otherwise → enter Tracking\. Queue no new request\.\n\s+Arm Gap in 4s/],
  ]) {
    const [,from,to]=edits[key];
    const edited=await fixture(t,original.replace(from,to));
    assert.doesNotMatch(base.text,pattern);
    assert.match(edited.text,pattern,key);
    if (key==="r28308b21") {
      const alarm=edited.rows[2];
      assert.equal(alarm.complete,true,JSON.stringify(alarm.gaps));
      const x=alarm.examples.find(x=>x.request);
      assert.equal(x.state.tag,"Queued");
      assert.equal(x.views.v1,"queued");
      assert.equal(x.request.status,"Settled");
      assert.equal(x.request.claimGen,1);
      assert.equal(x.afterPump.decisions[0].event,"Camera.take::Expired");
      assert.equal(x.afterPump.state.tag,"Missed");
      assert.equal(x.afterPump.views.v1,"missed");
      assert.equal(x.afterPump.input.atMs,x.inputs.at(-1).atMs);
    }
  }
});

test("the final query must cover the whole decision and the typed assignments",async t=>{
  const {plan,report,d,rows,file}=await fixture(t);
  const [,h]=eventJobs(plan);
  const cells=rows[1].claim.cells;
  for (const r of rows) {
    const script=join(d,r.proof.file);
    assert.equal(hash(readFileSync(script,"utf8")),r.proof.digest);
    assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split("\n"),r.proof.expected);
  }
  for (const edit of [
    a=>a.pop(),
    a=>a.push(a[0]),
    a=>a[0].condition.all.splice(0,1),
    a=>a[0].condition.all.find(x=>x.left==="now").op="<=",
    a=>a[0].values.find(x=>x.field==="sent.shot.direction").value.yes.literal="west",
    a=>a[0].values.find(x=>x.field==="safeUntil").value.key="saved.pair_by",
    a=>a[0].values.find(x=>x.field==="sent.shot.frames").value.literal=2,
    a=>a[1].values.find(x=>x.field==="saved.west").value.key="input.west",
    a=>a[1].entered=true,
    a=>a[0].values.pop(),
    a=>a[0].queue.kind="read",
  ]) {
    const changed=structuredClone(cells);
    edit(changed);
    assert.throws(()=>proveCases(plan,h,changed),/Incomplete or conflicting|Changed event|Missing or mistyped/);
  }
  for (const edit of [r=>r.claim.cells.pop(),r=>r.examples.pop(),r=>r.complete=false,
    r=>r.proof.expected.pop(),r=>r.proof.digest="bad"]) {
    const stale=structuredClone(report);
    edit(stale.rows[1]);
    assert.equal(checkedRules(stale,plan.digest).length,2);
  }
  assert.deepEqual(eventRuleLines(report,"stale"),[]);
  const p=await enforcedProgram(bin,file);
  const broken={...plan,handlers:plan.handlers.filter(x=>x!==h)};
  assert.throws(()=>eventRule(broken,p,h),/Incomplete handler inventory/);
  assert.throws(()=>eventRule({...plan,entryTimers:[]},p,h),/Different timer inventory/);
});

test("replay uses the real queue and cannot confirm a mistyped prediction",async t=>{
  const {file,rows}=await fixture(t);
  const p=await enforcedProgram(bin,file), fresh=await enforcedProgram(bin,file,p);
  const inputs=[{init:start,atMs:0},...[true,false].map((west,i)=>({atMs:400*i,
    event:{kind:"Beam",payload:{station:"Birch",strength:75,west}}}))];
  const path=[];
  for (const input of inputs) path.push(decideEarly(p,path.at(-1)?.frame,input));
  const claim=structuredClone(rows[1].claim);
  assert.equal((await replayEvent(fresh,path,claim)).request.payload.shot.frames,3);
  claim.cells[0].values.find(v=>v.field==="sent.shot.frames").value.literal=9;
  await assert.rejects(replayEvent(fresh,path,claim),/disagrees on sent.shot.frames/);
});

test("the score split is proved while an unsupported command value stays explicit",async t=>{
  const {report,text}=await fixture(t,read("auto-holdout/fresh/conference/app.gamma"));
  const row=report.rows.find(r=>r.state==="OneReport" && r.event==="Review");
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.complete,true);
  assert.deepEqual(row.claim.cells.map(c=>c.to),["OneReport","Declined","Oral","Poster"]);
  assert.match(text,/OneReport · Review/);
  assert.match(text,/saved\.score \+ input\.score < 7 or \(not saved\.expert and not input\.expert\)/);
  assert.match(text,/Else if saved\.score \+ input\.score ≥ 9 → finish in Oral/);
  assert.match(text,/Otherwise → finish in Poster/);
  const revised=original.replace("frames: 3","frames: first.strength * b.strength");
  const r=await fixture(t,revised);
  assert.match(r.text,/Unresolved values · sent.shot.frames/);
});

test("a changed outbox value defeats the rule and fails the installed command",async t=>{
  const {d,file}=await fixture(t),out=join(d,"report"),fault=join(d,"mutation.mjs");
  const runtime=new URL("../../runtime/src/index.ts",import.meta.url).href;
  writeFileSync(fault,`import {SqliteGammaStore} from ${JSON.stringify(runtime)};
    const original=SqliteGammaStore.prototype.dispatchEvent;
    SqliteGammaStore.prototype.dispatchEvent=function(machine,id,input,...rest) {
      const result=original.call(this,machine,id,input,...rest);
      if(input?.eventId==="rule-2") this.db.exec("UPDATE outbox SET payload_json=json_set(payload_json,'$.shot.frames',4) WHERE kind='Camera.take'");
      return result;
    };`);
  const cli=spawnSync(bin,["review",file,"--out",out,"--brief"],{encoding:"utf8",timeout:90000,
    env:{...process.env,NODE_OPTIONS:"--import="+pathToFileURL(fault).href}});
  assert.ifError(cli.error);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(cli.status,1,cli.stdout+cli.stderr);
  assert.equal(report.status,"failed");
  assert.equal(report.evidence.eventRules.status,"disagreement");
  assert.match(cli.stdout,/SQLite queue differs/);
  assert.deepEqual(checkedRules(report.evidence.eventRules,report.evidence.currentInduction.digest),[]);
});

test("a matching expiry result cannot hide a changed timer request or claim",async t=>{
  const [,from,to]=edits.r28308b21;
  const {file,rows}=await fixture(t,original.replace(from,to));
  const p=await enforcedProgram(bin,file), fresh=await enforcedProgram(bin,file,p);
  const alarm=rows.find(r=>r.event==="Gap"), path=[];
  for (const input of alarm.examples.find(x=>x.request).inputs)
    path.push(decideEarly(p,path.at(-1)?.frame,input));
  assert.equal((await replayEvent(fresh,path,alarm.claim)).afterPump.views.v1,"missed");
  const {claimPendingOutbox}=SqliteGammaStore.prototype;
  for (const [change,reason] of [
    [function(rows){ this.db.exec("UPDATE outbox SET timeout_ms=timeout_ms+1"); return rows; },/queue differs/],
    [rows=>rows.map(c=>({...c,claimGen:c.claimGen+1})),/expiry without an adapter call|different sequence/],
    [rows=>rows.map(c=>({...c,safeUntilMs:c.safeUntilMs+1})),/different sequence/],
  ]) {
    const mock=t.mock.method(SqliteGammaStore.prototype,"claimPendingOutbox",function(...args){
      return change.call(this,claimPendingOutbox.apply(this,args));
    });
    try { await assert.rejects(replayEvent(fresh,path,alarm.claim),reason); }
    finally { mock.mock.restore(); }
  }
});

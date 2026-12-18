import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {SqliteGammaStore} from "@gamma/runtime";
import {subjects} from "../auto-holdout/subjects.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {versions} from "./shuttle/edits.mjs";
import {compare,program} from "../../compiler/bin/model/compare.mjs";

function review(t,source,previous=versions.base,preserved=false) {
  const {dir}=fixture(t,source);
  writeFileSync(join(dir,"before.gamma"),previous);
  const run=invoke(dir,gamma,["review","before.gamma","only.gamma","--brief","--out","proof"]);
  assert.equal(run.status,preserved?0:1,run.stdout);
  const report=JSON.parse(readFileSync(join(dir,"proof","report.json")));
  const original=structuredClone(report),text=brief(report,"proof");
  assert.equal(report.status,preserved?"preserved":"changed");
  assert.equal(run.stdout,text+"\n");
  assert.deepEqual(report,original);
  const lines=text.split("\n");
  assert.ok(lines.length<=11 && lines.every(s=>s.length<=128),text);
  return {report,text,files:["before.gamma","only.gamma"].map(f=>join(dir,f))};
}

// Recover the actual zero-time example from the human report without
// consulting the source program or the report's trace.
function shuttleInputs(text) {
  const lines=text.split("\n").filter(s=>s.startsWith("  Replay "));
  return lines.flatMap((line,i)=>{
    const prefix="  Replay"+(lines.length===1?"":" "+(i+1)+"/"+lines.length)+" · ";
    assert.ok(line.startsWith(prefix) && line.endsWith(" at 0ms"),line);
    return line.slice(prefix.length,-7).split(" → ").map(token=>{
      const [,kind,id,data]=/^(\S+)(?: #(\d+))? (\{.+\})$/.exec(token);
      if (kind==="start") return {atMs:0,init:JSON.parse(data)};
      return {atMs:0,event:{kind,...id && {attemptId:Number(id),claimGen:1},payload:JSON.parse(data)}};
    });
  });
}

// Claim the actual request before the last reply on fresh stores.
// Its body comes from the outbox, independently of the incoming count.
async function pending(file,inputs) {
  const {bindings:{shuttleMachine:m}}=await compile(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    store.createInstance(m,"trip",inputs[0].init);
    for (const {event} of inputs.slice(1)) {
      if (event.attemptId) {
        const [cmd,...others]=store.claimPendingOutbox("trip",0,m.protocol.command);
        assert.equal(others.length,0);
        const {kind,attemptId,claimGen,payload}=cmd;
        assert.deepEqual([kind,attemptId,claimGen],[event.kind.split("::")[0],event.attemptId,event.claimGen]);
        if (event===inputs.at(-1).event) return {kind,attemptId,payload};
      }
      assert.equal(store.dispatchEvent(m,"trip",event).accepted,true);
    }
    assert.fail("Expected a final reply");
  } finally {store.close();}
}

const cases={
  original:[2,"Pending Depot.book · passengers changed from 2 to 1."],
  capacity:[2,"Pending Depot.book · passengers changed from 1 to 2."],
  oldFit:[1,'v1.message changed from "Full" to "Booking".'],
  newEcho:[1,'v1.message changed from "Full" to "Call depot".'],
  partial:[2,'v1.message changed from "Call depot" to "Ready".']
};
for (const [name,[seats,expected]] of Object.entries(cases)) test("paired inputs and consequence · "+name,async t=>{
  const {text,report,files}=review(t,versions[name]);
  assert.ok(text.includes(expected),text);
  const inputs=shuttleInputs(text);
  assert.deepEqual(inputs,report.evidence.search.change.trace);
  assert.equal(inputs[0].init.initial,1);
  const offer=name==="capacity"?1:2;
  if (offer===2) assert.deepEqual(inputs[1].event,{kind:"Correct",payload:{passengers:2}});
  assert.equal(inputs[offer].event.payload.asked,1);
  assert.equal(inputs[offer].event.payload.seats,seats);
  if (name==="oldFit") {
    const data=/Only the new version had Depot.book #2 pending with (\{.+\})\./.exec(text);
    assert.deepEqual(JSON.parse(data[1]),{trip:inputs[0].init.trip,bus:inputs[offer].event.payload.bus,passengers:2});
  }
  const request=report.evidence.search.change.replyTo;
  for (const file of files) assert.deepEqual(await pending(file,inputs),request);
  assert.ok(text.includes("both had "+request.kind+" #"+request.attemptId+" pending with "+JSON.stringify(request.payload)),text);
  if (name!=="partial") return;
  assert.equal(request.payload.passengers,2);
  assert.equal(inputs.at(-1).event.kind,"Depot.book::Confirmed");
  assert.equal(inputs.at(-1).event.payload.passengers,1);
  const detailed=/"initial":|Offered #1|Confirmed #2|Before the reply/;
  for (const corrupt of [
    e=>e.previousInduction.digest="other",
    e=>e.currentExecutions.program.digest="other",
    e=>e.search.enforcement="omitted",
    e=>e.search.change.replayed=false,
    e=>e.search.before.digest="other",
    e=>e.search.change.trace[2].event.payload.seats++,
    e=>e.search.change.trace[3].event.attemptId++,
    e=>e.search.change.replyTo.payload.passengers++,
    e=>e.search.change.after="Something else"
  ]) {
    const copy=structuredClone(report);
    corrupt(copy.evidence);
    assert.doesNotMatch(brief(copy),detailed);
  }
  // Formatting controls. Refresh the checksum to exercise the length,
  // whitespace, correlation and clock checks independently.
  for (const edit of [
    p=>p[0].init.trip="sensitive".repeat(80),
    p=>p[2].event.payload.bus="red  bus",
    p=>p[3].event.claimGen++,
    p=>p[1].atMs=500,
    p=>p.forEach((x,i)=>x.atMs=i)
  ]) {
    const copy=structuredClone(report),s=copy.evidence.search;
    edit(s.change.trace);
    s.replayDigest=hash(JSON.stringify([s.before.digest,s.after.digest,s.change]));
    const short=brief(copy);
    assert.doesNotMatch(short,detailed);
    assert.doesNotMatch(short,/sensitive|red bus/);
    assert.ok(short.includes(expected));
  }
});

test("an equivalent comparison adds no changed example",t=>{
  assert.doesNotMatch(review(t,versions.reversed,versions.base,true).text,/Replay|Pending Depot/);
});

test("a second request and a later clock value stay distinct",t=>{
  const show=id=>{
    const {source,previous}=subjects.find(x=>x.id===id);
    return review(t,source,previous).text;
  };
  const concurrent=show("checklist/accept-one");
  assert.match(concurrent,/Catalog\.exists::Listed #1 at 0ms/);
  assert.match(concurrent,/both had Catalog\.exists #1 pending with \{"ref":"pass-1"\}/);
  assert.match(concurrent,/Only the previous version had Catalog\.exists #2 pending with \{"ref":"permit-1"\}/);
  const timer=show("badge/wrong-answer");
  assert.match(timer,/Press\.proof::Ready #1 "value-1" at 0ms/);
  assert.match(timer,/timer Dry #1 \{"at":7000\} → Press\.print::Printed #2 "value-1" at 7s/);
});

test("a guarded pair can accept the second of two live calls to the same operation",async t=>{
  const {source,previous}=subjects.find(x=>x.id==="checklist/accept-one");
  const entries=[previous,source].map(s=>fixture(t,s
    .replace("exists(pass, timeout:",'exists("left", timeout:')
    .replace("exists(permit, timeout:",'exists("right", timeout:')+
    '\ncontract { enforce second on Catalog.exists::Listed(ref) => ref == "right" }\n').file);
  const search=await compare(gamma,entries,{},[],{enforced:true});
  const [a,b]=await Promise.all(entries.map(file=>program(gamma,file,false)));
  assert.equal(a.info.ignoredEnforcements,1);
  assert.equal(b.info.ignoredEnforcements,1);
  assert.equal(search.before.ignoredEnforcements,0);
  assert.equal(search.after.ignoredEnforcements,0);
  assert.ok(search.explored.bothRejected>0);
  const evidence={search,previousExecutions:{program:a.info},currentExecutions:{program:b.info}};
  const show=()=>brief({files:entries,status:"changed",evidence});
  assert.match(show(),/Catalog\.exists::Listed #2 at 0ms/);
  assert.match(show(),/Only the previous version had Catalog\.exists #1 pending with \{"ref":"left"\}/);
  search.after.ignoredEnforcements=1;
  assert.doesNotMatch(show(),/Listed #2|#1 pending/);
});

import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {ContractError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {messagePairLines,messagePairs} from "../../compiler/bin/model/event-message.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {scriptedRun} from "../../compiler/bin/model/scripted-run.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const proposal=readFileSync(join(import.meta.dirname,"../exp7-pi/proposal.gamma"),"utf8");
const json=x=>JSON.parse(JSON.stringify(x));
async function fixture(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-join-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  const {digest}=inductionPlan(bin,file);
  const report=json(await eventRules(bin,file,digest,undefined,{direct:true}));
  assert(checkedRules(report,digest,{direct:true}).length,report.error);
  return {file,digest,report,search:(r=report)=>messagePairs(bin,file,digest,r)};
}

test("two different reviewed records lead to the very same timed command",async t=>{
  const {digest,report,search}=await fixture(t,proposal);
  const r=json(await search());
  assert.equal(r.status,"sampled",r.error);
  assert.equal(r.explored.stores,2);
  const [row]=r.rows,[a,b]=row.histories;
  assert.deepEqual(row.keys,["saved.first","saved.second"]);
  assert.deepEqual(a.context,b.context);
  assert.deepEqual(a.schedule,b.schedule);
  assert.deepEqual(a.request,b.request);
  assert.deepEqual(a.request,{kind:"Tools.finish",payload:{id:a.context.id,text:"after:a,b,c"},
    attemptId:3,timeoutMs:5000,safeUntilMs:null,readonly:false,status:"Dispatched",claimGen:1});
  for (const [e,value] of [[a,{first:"a,b",second:"c"}],[b,{first:"a",second:"b,c"}]]) {
    const inputs=structuredClone(report.rows[0].examples[0].inputs);
    inputs.find(i=>i.event?.kind==="Tools.review::Checked").event.payload=value;
    assert.deepEqual(e.inputs,inputs);
    assert.deepEqual(e.prior,{tag:"Delaying",value});
    assert.deepEqual(e.state,{tag:"Recording",value});
    assert.equal(e.inputs.at(-1).atMs,30);
    assert.equal(e.inputs.at(-1).event.kind,"Elapsed");
  }
  const lines=messagePairLines(r,digest);
  assert(lines.every(s=>s.length<=126));
  assert.match(lines.join("\n"),/Tools\.finish.*Elapsed.*"after:a,b,c"/);
  assert.match(lines.join("\n"),/\("a,b", "c"\).*\("a", "b,c"\)/);
  assert.deepEqual(messagePairLines(r,"stale"),[]);
  for (const edit of [e=>e.context.id="changed",e=>e.inputs.pop(),e=>e.request.timeoutMs++,
    e=>e.request.kind="Other",e=>e.request.payload.id="another",e=>e.prior.value.second="other"]) {
    const stale=json(r);
    edit(stale.rows[0].histories[1]);
    assert.deepEqual(messagePairLines(stale,digest),[]);
  }
  const word=report.rows[0].claim.cells[0].values.find(v=>v.field==="sent.text").value.word;
  word[2][2]=";";
  assert.equal(await search(),undefined);
});

const label=`module Label
version 1
event { Print { project_id: String, short_code: String } }
external Box {
  send readonly label(text: String, timeout: Duration) -> Placed | TimedOut
}
states v1 { Waiting Printing terminal Closed }
machine Label uses Box {
  init() => enter Waiting
  state Waiting {
    on Print(v) => {
      send Box.label(v.project_id + v.short_code, timeout: 1s)
      enter Printing
    }
  }
  state Printing {
    ignore Print
    on Box.label::{Placed | TimedOut} => enter Closed
  }
}`;

test("ordinary callers support adjacent operands and multi-unit separators under a guard",async t=>{
  for (const sep of ["","!🐠"]) {
    const source=label.replace(" + v.short_code",' + "' + sep + '" + v.short_code')+
      '\ncontract { enforce clean on Box.label(t) => t != "blocked" }';
    const {digest,report,search}=await fixture(t,source);
    assert.equal(report.rows.length,0);
    assert.equal(report.direct.length,1);
    const r=json(await search());
    assert.equal(r.rows.length,1,r.error);
    assert.equal(messagePairLines(r,digest).length,2);
    const [a,b]=r.rows[0].histories;
    assert.deepEqual(a.inputs[1].event.payload,{projectId:"a"+sep+"b",shortCode:"c"});
    assert.deepEqual(b.inputs[1].event.payload,{projectId:"a",shortCode:"b"+sep+"c"});
    assert.deepEqual(a.request,b.request);
    assert.equal(a.request.payload.text,"a"+sep+"b"+sep+"c");
    assert.equal(a.request.status,"Pending");
  }
});

// Independently submit both examples to the ordinary runner and read the
// durable request, including its timeout and any additional payload.
async function command(file,projectId,shortCode) {
  const p=await enforcedProgram(bin,file);
  return scriptedRun(await enforcedProgram(bin,file,p),async run=>{
    await run.step({atMs:0,init:{}});
    await run.step({atMs:0,event:{kind:"Print",payload:{projectId,shortCode}}});
    assert(!run.store.db.isTransaction);
    const row=run.store.db.prepare("SELECT kind,payload_json,timeout_ms FROM outbox WHERE status='Pending'").get();
    return {operation:row.kind,payload:JSON.parse(row.payload_json),timeout:row.timeout_ms};
  });
}

test("a saved value and a later event can supply opposite sides",async t=>{
  const source=`module Print
version 1
event { Start(String) Finish(String) }
external Lab { send readonly print(text: String, timeout: Duration) -> Set | TimedOut }
states v1 { Idle Active(String) Pending terminal Closed }
machine Print uses Lab {
  init() => enter Idle
  state Idle {
    on Start(x) => enter Active(x)
    ignore Finish
  }
  state Active(s) {
    ignore Start
    on Finish(x) => {
      send Lab.print(s + "-" + x, timeout: 2s)
      enter Pending
    }
  }
  state Pending {
    ignore Start
    ignore Finish
    on Lab.print::{Set | TimedOut} => enter Closed
  }
}`;
  const {search}=await fixture(t,source);
  const [row]=(await search()).rows;
  assert.deepEqual(row.keys,["saved","input"]);
  const [a,b]=row.histories;
  assert.deepEqual([a.prior.value,a.inputs.at(-1).event.payload],["a-b","c"]);
  assert.deepEqual([b.prior.value,b.inputs.at(-1).event.payload],["a","b-c"]);
  assert.deepEqual(a.request,b.request);
  assert.equal(a.request.payload.text,"a-b-c");
});

test("a second field or a timeout distinguishes otherwise equal labels",async t=>{
  for (const source of [
    label.replace("text: String,","text: String, project: String,").replace("v.short_code,","v.short_code, v.project_id,"),
    label.replace("timeout: 1s",'timeout: if v.project_id == "a" { 1s } else { 2s }'),
  ]) {
    const {file,digest,search}=await fixture(t,source);
    const r=await search();
    assert.equal(r.status,"sampled",r.error);
    assert.deepEqual(r.rows,[]);
    assert.deepEqual(messagePairLines(r,digest),[]);
    const a=await command(file,"ab","c"),b=await command(file,"a","bc");
    assert.equal(a.payload.text,"abc");
    assert.equal(b.payload.text,a.payload.text);
    assert.notDeepEqual(a,b);
  }
});

test("a rejected trial and a guessed append cannot supply a pair",async t=>{
  const guard=await fixture(t,label+'\ncontract { enforce clean on Box.label(t) => t != "abc" }');
  assert.deepEqual((await guard.search()).rows,[]);
  await assert.rejects(command(guard.file,"a","bc"),ContractError);
  const choice=await fixture(t,label.replace("v.project_id + v.short_code",
    'if v.project_id == "a" { "a" } else { v.project_id + v.short_code }'));
  assert.equal(await choice.search(),undefined);
});

test("even an identical host edit to both requests disagrees with the decision",async t=>{
  const {digest,search}=await fixture(t,label);
  const proto=SqliteGammaStore.prototype,original=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args){
    original.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE kind='Box.label'").run().changes;
  });
  const result=await search();
  assert(changed);
  assert.equal(result.status,"disagreement",result.error);
  assert.deepEqual(messagePairLines(result,digest),[]);
  assert.match(result.error,/queue differs/);
});

test("a standard review shows both input pairs and retains the two histories",async t=>{
  const {digest,file}=await fixture(t,proposal),dir=join(file,"..","evidence");
  const output=execFileSync(bin,["review",file,"--brief","--out",dir],{encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(dir,"report.json")));
  assert.equal(r.status,"analyzed");
  const lines=messagePairLines(r.evidence.messagePairs,digest);
  assert.equal(lines.length,2);
  assert.ok(lines.every(line=>output.includes(line)));
  assert.equal(r.evidence.messagePairs.explored.stores,2);
});

import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const root=resolve(import.meta.dirname,"../.."),bin=join(root,"compiler/bin/gamma");
const read=f=>readFileSync(join(root,f),"utf8");
const pickup=read("compiler/starter/machine/main.gamma");
const visit=read("04-bench/exp6-first-use/appointments/main.gamma");
const tint=read("04-bench/tint/tint.gamma");

async function run(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-direct-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  const {digest}=inductionPlan(bin,file);
  const report=JSON.parse(JSON.stringify(await eventRules(bin,file,digest,dir,{direct:true})));
  const rows=checkedRules(report,digest,{direct:true});
  const text=eventRuleLines(report,digest).join("\n");
  return {digest,dir,file,report,rows,text};
}

test("the entire pickup consists of two single exits, with no queue or implicit ignores",async t=>{
  const {digest,dir,report,rows,text}=await run(t,pickup);
  assert.equal(report.status,"analyzed");
  assert.deepEqual(report.rows,[]);
  assert.deepEqual(rows.map(r=>r.event),["Arrive","Collect"]);
  assert.match(text,/Arrive .*\n.*enter Ready.*\n.*next = input.shelf/);
  assert.match(text,/Collect .*\n.*finish in Collected.*\n.*next = saved/);
  assert.deepEqual(rows.map(r=>r.examples[0].state.tag),["Ready","Collected"]);
  for (const row of rows) {
    assert.equal(row.complete,true);
    const file=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(file,"utf8")),row.proof.digest);
    assert.equal(execFileSync("z3",[file],{encoding:"utf8"}).trim(),"sat\nunsat");
  }
  const other=await run(t,pickup.replace("Collected(shelf) }",'Collected("other") }'));
  assert.match(other.text,/next = "other"/);
  assert.equal(other.rows[1].examples[0].state.value,"other");
  assert.deepEqual(checkedRules(report,other.digest,{direct:true}),[]);
  for (const mutate of [
    r=>r.claim.cells[0].values.pop(),r=>r.examples[0].state.value="other",r=>r.proof.expected.reverse()
  ]) {
    const bad=structuredClone(report);
    mutate(bad.direct[1]);
    assert.deepEqual(checkedRules(bad,digest,{direct:true}).map(r=>r.event),["Arrive"]);
    assert.doesNotMatch(eventRuleLines(bad,digest).join("\n"),/Collect/);
  }
});

test("one unbranched alarm stands alongside the two check-in outcomes",async t=>{
  const {digest,report,rows}=await run(t,visit);
  assert.deepEqual(checkedRules(report,digest).map(r=>r.event),["CheckIn"]);
  assert.deepEqual(rows.map(r=>r.event),["CheckIn","Expired"]);
  const alarm=rows[1];
  assert.equal(alarm.claim.timer,true);
  assert.equal(alarm.claim.delayMs,3000);
  assert.equal(alarm.examples[0].state.tag,"NoShow");
  assert.equal(alarm.examples[0].inputs.at(-1).atMs,3000);
  const early=await run(t,visit.replace("after 3s","after 2s"));
  assert.equal(early.rows[1].examples[0].inputs.at(-1).atMs,2000);
  assert.equal(early.rows[1].examples[0].state.value,3000);
});

test("three unconditional reads and five discards fit alongside a release decision",async t=>{
  const {report,rows,text}=await run(t,tint);
  assert.equal(report.directTruncated,undefined);
  assert.equal(report.direct.length,8);
  assert.equal(rows.length,9);
  assert.equal(rows[0].event,"Release");
  const scans=rows.filter(r=>r.event==="Scan");
  assert.deepEqual(scans.map(r=>r.state),["Ready","Retry","Retint"]);
  for (const row of scans) {
    const {request,inputs,context,state}=row.examples[0];
    assert.equal(request.kind,"Meter.read");
    assert.equal(request.readonly,true);
    assert.equal(request.payload.batch,context.batch);
    assert.equal(request.payload.chip,inputs.at(-1).event.payload.chip);
    assert.equal(state.value,request.payload.chip);
  }
  assert.equal(text.match(/sent\.chip = input\.chip/g).length,3);
  const changed=await run(t,tint.replace("read(batch, e.chip,","read(batch, batch,"));
  assert.equal(changed.text.match(/sent\.chip = input\.chip/g).length,2);
  assert.match(changed.text,/sent\.chip = start\.batch/);
  assert.equal(changed.report.rows[0].event,"Release");
});

test("an altered queue on a single exit withdraws every rule in the account",async t=>{
  const proto=SqliteGammaStore.prototype, original=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args){
    original.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET timeout_ms=1 WHERE kind='Meter.read'").run().changes;
  });
  const {report,rows,text}=await run(t,tint);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(rows,[]);
  assert.equal(text,"");
});

test("the standard review writes checked direct results when no other handler exists",async t=>{
  const {dir,file,digest}=await run(t,pickup),out=join(dir,"result");
  const summary=execFileSync(bin,["review",file,"--out",out],{encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.deepEqual(checkedRules(r.evidence.eventRules,digest,{direct:true}).map(r=>r.event),["Arrive","Collect"]);
  assert.match(summary,/next = input.shelf/);
});

test("additional straight handlers cannot displace branches, alarms or guards",async t=>{
  const extras=Array.from({length:4},(_,i)=>"Extra"+i);
  const expanded=tint.replace("event {","event {\n  "+extras.join("\n  "))
    .replace(/(  state .*?\{)\n/g,(_,s)=>s+"\n    "+extras.map(k=>"on "+k+" => { enter Discarded }").join("\n    ")+"\n");
  const {report,rows}=await run(t,expanded);
  assert.equal(report.directTruncated,true);
  assert.equal(report.direct.length,report.limits.rows);
  assert.equal(report.truncated,undefined);
  assert.equal(rows[0].event,"Release");
  assert.equal(rows[0].complete,true);
});

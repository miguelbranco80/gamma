import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {helperRule} from "../../compiler/bin/model/reply-helper-proof.mjs";
import {replayHelper} from "../../compiler/bin/model/reply-helper-run.mjs";
import {checkedHelpers,helperSummary,replyHelpers} from "../../compiler/bin/model/reply-helpers.mjs";
import {directReplyStep} from "../../compiler/bin/model/reply-prefixes.mjs";
import {versions} from "../auto-holdout/museum/variants.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dispatch=readFileSync(join(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
async function analyze(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-helper-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file,undefined,{views:true});
  const report=await replyHelpers(gamma,file,plan.digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedHelpers(JSON.parse(JSON.stringify(report)),plan.digest);
  for (const row of rows) {
    const proof=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(proof)),row.proof.digest);
    const answers=execFileSync("z3",[proof],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,[...row.claim.cells.map(()=>"sat"),"unsat"]);
  }
  return {file,plan,report,rows};
}

for (const [version,limit] of [["base",60],["D",55]]) test("each public loan result at limit "+limit,async t=>{
  const {report,rows,plan}=await analyze(t,versions.get(version));
  assert.equal(rows.length,9);
  assert.match(helperSummary(report,plan.digest,true)[0],new RegExp("saved.peak − "+limit));
  for (const tag of ["Found","Missing","TimedOut"]) {
    const fields=rows.filter(r=>r.event==="Lab.lookup::"+tag);
    assert.deepEqual(fields.map(r=>r.field.to[0]),["phase","custodian","excess"]);
    assert.deepEqual(fields.map(r=>r.claim.cells.length),tag==="Found"?[2,2,3]:[1,1,2]);
    assert(fields[1].examples.some(e=>e.change?.path.at(-1)==="lender"));
    assert(fields[2].examples.some(e=>e.change?.path.at(-1)==="humidity"));
    for (const row of fields) for (const e of row.examples) {
      const readings=e.inputs.filter(i=>i.event?.kind==="Reading").map(i=>i.event.payload.humidity);
      const peak=Math.max(0,...readings),custodian=e.inputs[0].init.lender,last=e.inputs.at(-1);
      const stored=tag==="Found" && last.event.payload.sound && last.event.payload.sealIntact && peak<=limit;
      assert.equal(last.atMs-e.inputs.at(-2).atMs,tag==="TimedOut"?5000:0);
      assert.deepEqual(e.prior,{tag:"Inspecting",value:{custodian,peak}});
      assert.equal(e.state.tag,stored?"Stored":"Referred");
      const expected={phase:stored?"stored":"staff review",custodian,excess:Math.max(0,peak-limit)};
      assert.equal(e.shown,expected[row.field.to[0]]);
    }
  }
  assert.deepEqual(checkedHelpers(report,"other"),[]);
  report.rows[0].examples[0].shown="altered";
  assert.deepEqual(checkedHelpers(report,plan.digest),[]);
});

test("an invalid Nat, a missing assignment or a false hint cannot certify a smaller result",async t=>{
  const bad=await analyze(t,versions.get("I"));
  assert.equal(bad.rows.length,6);
  assert(bad.rows.every(r=>r.field.to[0]!=="excess"));
  const {file,plan,rows}=await analyze(t,versions.get("base"));
  const p=await enforcedProgram(gamma,file);
  const job=rows.find(r=>r.event.endsWith("::Found") && r.field.to[0]==="excess");
  const exit=x=>x.handlers.find(h=>h.event===job.event).routes[1];
  for (const edit of [
    x=>exit(x).views.fields["v1.excess"]="0",
    x=>delete exit(x).updates["saved.peak"],
    x=>x.viewExpressions.functions.find(f=>f.name==="limit").body=57,
    x=>x.viewExpressions.functions.find(f=>f.name==="card").params.reverse(),
    x=>x.viewExpressions.arms.splice(x.viewExpressions.arms.findIndex(a=>a.state==="Referred"),1),
  ]) {
    const changed=structuredClone(plan);
    edit(changed);
    assert.throws(()=>helperRule(changed,p,job));
  }
  assert.throws(()=>helperRule(plan,p,job,job.claim.cells.slice(1)));
  const sample=job.examples.find(e=>e.shown>0),path=[];
  for (const input of sample.inputs) path.push(directReplyStep(p,path.at(-1)?.frame,input,new Set()));
  const fresh=await enforcedProgram(gamma,file,p);
  const views={v1:s=>({...fresh.views.v1(s),excess:0})};
  await assert.rejects(replayHelper({...fresh,views},path,job.claim,sample.case),/View differs/);
  const machine={...fresh.machine,step(...args) {
    const r=fresh.machine.step(...args);
    for (const c of r.outboxCmds) c.payload.receipt="other receipt";
    return r;
  }};
  await assert.rejects(replayHelper({...fresh,machine},path,job.claim,sample.case),/queue differs/);
});

test("the print desk joins both operands in order after the alarm, timeout or restart",async t=>{
  const {file,plan,rows}=await analyze(t,dispatch);
  assert.deepEqual(rows.map(r=>r.event),["Press.book::Reserved","Press.book::TimedOut","Press.book::UncertainCrash"]);
  assert.deepEqual(rows.map(r=>r.claim.cells.length),[2,1,1]);
  for (const row of rows) {
    assert(row.examples.some(e=>e.change?.path.at(-1)==="ticket"));
    for (const e of row.examples) {
      const alarm=e.inputs.find(i=>i.event?.kind==="Select");
      assert.equal(alarm.atMs,10000);
      assert.equal(e.reboots.length,Number(row.event.endsWith("::UncertainCrash")));
      const reply=e.inputs.at(-1).event.payload,quote=e.prior.value;
      const accepted=row.event.endsWith("::Reserved") && reply.order===e.context.order &&
        reply.press===quote.press && reply.ticket===quote.ticket;
      assert.equal(e.shown,(accepted?"Reserved ":"Check ")+quote.press+" / "+quote.ticket);
    }
  }
  const p=await enforcedProgram(gamma,file),[job]=rows;
  for (const change of [xs=>xs.reverse(),xs=>xs[2]="/",xs=>xs.pop()]) {
    const offers=structuredClone(job.claim.cells);
    change(offers[0].parts);
    assert.throws(()=>helperRule(plan,p,job,offers));
  }
});

// The caller's s denotes a record, while print's s is only the first
// argument. Resolve both arguments before entering the helper's scope.
const rail=`module Platform
version 1
type Delay { stop_code: String, minutes: Nat }
type Display { station: String, charge: Nat, late: Bool }
fn grace() -> Nat { 9 }
fn print(s: String, d: Delay) -> Display {
  let m = d.minutes
  let amount = if m > grace() { m - grace() } else { 0 }
  Display { station: s, charge: amount, late: m > grace() }
}
external Rail { send readonly watch(timeout: Duration) -> Seen(Delay) | TimedOut }
states v1 { Waiting terminal Closed(Delay) }
machine Platform uses Rail {
  init() => { send Rail.watch(timeout: 2s) enter Waiting }
  state Waiting {
    on Rail.watch::Seen(x) => enter Closed(x)
    on Rail.watch::TimedOut => enter Closed(Delay { stop_code: "?", minutes: 0 })
  }
}
view v1 -> Display {
  Waiting => Display { station: "waiting", charge: 0, late: false }
  Closed(s) => print(s.stop_code, s)
}
contract { enforce feasible on Rail.watch::Seen(d) => d.minutes <= 20 }`;

test("new reply data reaches a helper through a fresh lexical scope, subject to the real guard",async t=>{
  const {rows,file,plan}=await analyze(t,rail);
  const source=inductionPlan(gamma,file);
  assert.ok(!source.constants.includes(9));
  assert.deepEqual(plan.constants.slice(0,source.constants.length),source.constants);
  assert.ok(plan.constants.includes(9),"The helper boundary must be available to view replay");
  assert.equal(rows.length,6);
  for (const row of rows) for (const e of row.examples) {
    const x=e.inputs.at(-1).event.payload??{stopCode:"?",minutes:0};
    assert(x.minutes<=20);
    const result={station:x.stopCode,late:x.minutes>9,charge:Math.max(0,x.minutes-9)};
    assert.equal(e.shown,result[row.field.to[0]]);
  }
  const denied=await analyze(t,rail.replace("<= 20","<= 9"));
  const charge=denied.report.rows.find(r=>r.event.endsWith("::Seen") && r.field.to[0]==="charge");
  assert.equal(charge.status,"open");
  assert.match(charge.reason,/Missing guarded SQLite/);
  assert(denied.rows.every(r=>r.event!==charge.event || r.field.to[0]!=="charge"));
});

test("a literal exit keeps its own condition beside a split helper exit",async t=>{
  const mixed=rail.replace("terminal Closed(Delay)","terminal Closed(Delay) terminal Free")
    .replace("Seen(x) => enter Closed(x)","Seen(x) => { if x.minutes == 0 { enter Free } else { enter Closed(x) } }")
    .replace("Closed(s) =>",'Free => Display { station: "empty", charge: 0, late: false }\n  Closed(s) =>');
  const {rows}=await analyze(t,mixed);
  const charge=rows.find(r=>r.event.endsWith("::Seen") && r.field.to[0]==="charge");
  assert.deepEqual(charge.claim.cells.map(c=>c.to),["Free","Closed","Closed"]);
  for (const e of charge.examples) {
    const {minutes}=e.inputs.at(-1).event.payload;
    assert.equal(e.state.tag,minutes===0?"Free":"Closed");
    assert.equal(e.shown,Math.max(0,minutes-9));
  }
});

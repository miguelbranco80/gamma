// Check the source split, the exact reply field and independent SQLite
// reads. The first solver choice can give every String the same value.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { decision } from "../../compiler/bin/model/guided-replay.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { tableLines } from "../../compiler/bin/model/reply-table-text.mjs";
import { checkedTables,replayTable,replyTables } from "../../compiler/bin/model/reply-table-run.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=`module Museum version 1
type Receipt { ticket_id: String, note: String }
type Ticket { code: String }
type Board { pass_text: String }
external Desk {
  send readonly lookup(visitor: String, timeout: Duration) -> Found(Receipt) | Closed | TimedOut
}
states v1 { Waiting terminal Ready(Ticket) terminal Away terminal Late }
machine Museum(visitor: String) uses Desk {
  init() => { send Desk.lookup(visitor, timeout: 1s) enter Waiting }
  state Waiting {
    on Desk.lookup::Found(r) => { let code = r.ticket_id enter Ready(Ticket { code: code }) }
    on Desk.lookup::Closed => { enter Away }
    on Desk.lookup::TimedOut => { enter Late }
  }
}
view v1 -> Board {
  Waiting => Board { pass_text: "wait" }
  Late => Board { pass_text: "ask" }
  Away => Board { pass_text: "later" }
  Ready(t) => Board { pass_text: ("pass " + t.code) + "!" }
}`;
const view='("pass " + t.code) + "!"';
const enter="let code = r.ticket_id enter Ready(Ticket { code: code })";
const show=expr=>source.replace(view,expr);

function build(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-reply-text-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file);
  return {dir,file,plan,run:(projection=plan)=>replyTables(gamma,file,plan.digest,projection,dir)};
}

test("a nested reply crosses a renamed slot and appears between exact literal strings",async t=>{
  const {dir,file,plan,run}=build(t,source), report=await run(), [row]=report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual(row.claim.entries[0].cells[0].text,{
    source:"input.ticket_id",stored:"saved.code",prefix:"pass ",suffix:"!"
  });
  const script=readFileSync(join(dir,row.proof.file),"utf8");
  assert.deepEqual(execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/),
    ["sat","sat","sat","unsat"]);
  assert.deepEqual(tableLines(report,plan.digest,true),[
    'Waiting · Desk.lookup → v1.pass_text · Found "pass " + reply.ticket_id + "!". Closed "later". TimedOut "ask".'
  ]);
  const [a,b,closed,late]=row.samples;
  const first=a.trace.at(-1).event.payload,second=b.trace.at(-1).event.payload;
  assert.notEqual(first.ticketId,second.ticketId);
  const changed=structuredClone(a.trace);
  changed.at(-1).event.payload.ticketId=second.ticketId;
  assert.deepEqual(b.trace,changed);
  assert.deepEqual(row.samples.map(s=>s.shown),["pass "+first.ticketId+"!","pass "+second.ticketId+"!","later","ask"]);
  assert.deepEqual([closed.state,late.state],["Away","Late"]);
  const p=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>10});
  try {
    for (const ticketId of ["", "x", " x ", "élève 👁", "A\nB"]) {
      const id=JSON.stringify(["independent",ticketId]);
      db.createInstance(p.machine,id,{visitor:"visitor"});
      const [{attemptId,claimGen}]=db.claimPendingOutbox(id,1,p.machine.protocol.command);
      const payload={ticketId,note:"other"};
      assert(db.dispatchEvent(p.machine,id,{kind:"Desk.lookup::Found",payload,attemptId,claimGen}).accepted);
      const {state}=db.getState(id);
      assert.equal(state.value.code,ticketId);
      assert.equal(p.views.v1(state).passText,"pass "+ticketId+"!");
    }
  } finally { db.close(); }
});

test("a different copy changes the answer and one label plus a copy still makes a table",async t=>{
  for (const [expr,from,prefix,suffix] of [
    [view,"note","pass ","!"],['t.code + "!"',"ticket_id","","!"],
    ['"👁 " + ("β" + t.code + "😄")',"ticket_id","👁 β","😄"],["t.code","ticket_id","",""]
  ]) {
    const text=show(expr).replace("r.ticket_id","r."+from).replace('"ask"','"later"');
    const result=await build(t,text).run(),[row]=result.rows;
    assert.equal(row.status,"proved",row.reason);
    assert.deepEqual(row.claim.entries[0].cells[0].text,{source:"input."+from,stored:"saved.code",prefix,suffix});
    assert(tableLines(result,result.digest,true)[0].includes("reply."+from));
  }
});

test("a launch copy between literal strings changes only with the visitor, never the reply",async t=>{
  const {plan,run}=build(t,source.replace("r.ticket_id","visitor"));
  const result=await run(),[row]=result.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual(row.claim.entries[0].cells[0].text,{
    source:"start.visitor",stored:"saved.code",prefix:"pass ",suffix:"!"
  });
  const [a,b]=row.samples;
  assert.notEqual(a.trace[0].init.visitor,b.trace[0].init.visitor);
  assert.deepEqual(a.trace.slice(1),b.trace.slice(1));
  for (const sample of [a,b]) assert.equal(sample.shown,"pass "+sample.trace[0].init.visitor+"!");
  assert.deepEqual(tableLines(result,plan.digest,true),[
    'Waiting · Desk.lookup → v1.pass_text · Found "pass " + start.visitor + "!". Closed "later". TimedOut "ask".'
  ]);
  assert.doesNotMatch(tableLines(result,plan.digest).join("\n"),/Here reply means/);
  row.claim.entries[0].cells[0].text.source="input.ticket_id";
  assert.deepEqual(checkedTables(result,plan.digest),[]);
});

test("a different stored visitor after the final commit rejects the launch claim",async t=>{
  const {plan,run}=build(t,source.replace("r.ticket_id","visitor"));
  const read=SqliteGammaStore.prototype.getContext;
  t.mock.method(SqliteGammaStore.prototype,"getContext",function(id) {
    const context=read.call(this,id);
    return this.getState(id)?.state.tag==="Ready" ? {...context,visitor:context.visitor+"!"} : context;
  });
  const report=await run();
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/SQLite stored a different state or launch context/);
  assert.deepEqual(checkedTables(report,plan.digest),[]);
});

test("computed lookalikes, changing origins and unsafe evaluations leave the table open",async t=>{
  const refined='type Label = String where self != ""\n';
  const typed=source.replace("type Receipt",refined+"type Receipt");
  const sibling=source.replace(/Board \{ pass_text: (.+?) \}/g,(_,v)=>
    "Board { pass_text: "+v+", count: "+(v==="String" ? "Int" : v===view ? "2 / 0" : "0")+" }");
  for (const [name,text] of Object.entries({
    twoReads:show("t.code + t.code"),
    arithmetic:show('if 1 / 0 == 2 { "none" } else { "pass " + t.code }'),
    helper:show('format(t.code)').replace("external Desk",'fn format(s: String) -> String { "pass " + s }\nexternal Desk'),
    mixed:source.replace("r.ticket_id",'if r.note == "switch" { visitor } else { r.ticket_id }'),
    launch:typed.replace("r.ticket_id","visitor").replace("machine Museum(visitor: String)","machine Museum(visitor: Label)"),
    fixed:source.replace("r.ticket_id","visitor")+'\ncontract { enforce fixed on Desk.lookup(v) => v == "only" }',
    conditional:source.replace("r.ticket_id",'if r.note == "switch" { r.note } else { r.ticket_id }'),
    branch:source.replace(enter,'if r.note == "switch" { enter Ready(Ticket { code: r.note }) } else { '+enter+' }'),
    discarded:source.replace(enter,'let hidden = if r.note == "rare" { 1 / 0 } else { 3 } '+enter),
    single:source.replace(enter,'if r.ticket_id == "only" { '+enter+' } else { enter Away }'),
    input:typed.replace("ticket_id: String","ticket_id: Label"),
    state:typed.replace("code: String","code: Label"),
    result:typed.replace("pass_text: String","pass_text: Label"),
    sibling
  })) {
    const {plan,run}=build(t,text),result=await run();
    assert.equal(result.status,"analyzed",name+" "+result.error);
    assert.equal(result.rows[0].status,"open",name);
    assert.deepEqual(checkedTables(result,plan.digest),[],name);
    if (name==="discarded") assert.match(result.rows[0].reason,/Incomplete proof/);
    if (name==="single") assert.match(result.rows[0].reason,/Missing guarded replay/);
  }
});

test("a changed view or stale attribution cannot inherit a proof",async t=>{
  const {file,plan,run}=build(t,source),wrong=structuredClone(plan);
  wrong.viewText[0].suffix=".";
  const stale=await run(wrong);
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/Changed source view/);
  const result=await run(),[row]=result.rows;
  const p=await enforcedProgram(gamma,file),fresh=await enforcedProgram(gamma,file,p);
  const [a,b]=row.samples;
  // A constant learned from the first example passes that example.
  const changed={...fresh,views:{v1:()=>({passText:a.shown})}};
  const [{event,cells}]=row.claim.entries;
  const check=sample=>{
    let frame;
    const path=sample.trace.map(({from,...input})=>{
      const next=decision(p,frame,input);
      frame=next.frame;
      return {input,...next};
    });
    return replayTable(changed,path,row.claim,{event,cell:cells[0]});
  };
  assert.deepEqual(await check(a),a);
  await assert.rejects(check(b),RequestMismatch);
  row.claim.entries[0].cells[0].text.source="input.note";
  assert.deepEqual(tableLines(result,plan.digest,true),[]);
});

for (const [name,operation,label] of [
  ["field/subtitle/app","Feed.attach","live "],
  ["badge","Press.print","Badge "],
  ["badge","Press.receipt","Badge "]
]) test("the complete table includes text from "+operation,async t=>{
  const text=readFileSync(join(import.meta.dirname,"../auto-holdout/"+name+".gamma"),"utf8");
  const {run,plan}=build(t,text),result=await run();
  const row=result.rows.find(r=>r.operation===operation);
  assert.equal(row.status,"proved",row.reason);
  const [a,b]=row.samples;
  assert.deepEqual(a.trace.slice(0,-1),b.trace.slice(0,-1));
  assert.notEqual(a.shown,b.shown);
  for (const s of [a,b]) assert.equal(s.shown,label+s.trace.at(-1).event.payload);
  if (operation==="Feed.attach") {
    assert.deepEqual(row.samples.map(s=>s.shown).slice(2),["held","held","audit","audit"]);
    assert.equal(row.samples.at(-1).reboots.length,1);
    assert.match(tableLines(result,plan.digest,true).join("\n"),/Published "live " \+ reply\. Refused\/Expired "held"\. TimedOut\/UncertainCrash "audit"/);
  }
});

test("the wildlife review keeps every camera answer, including a changed crash outcome",t=>{
  const text=readFileSync(join(import.meta.dirname,"../wildlife/crossing.gamma"),"utf8");
  const {dir,file,plan}=build(t,text.replace("=> { enter Inspect }","=> { enter Missed }"));
  const out=join(dir,"review");
  const brief=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  const {evidence:{replyTables:report}}=JSON.parse(readFileSync(join(out,"report.json")));
  assert.match(brief,/Saved "saved " \+ reply\. Full "full"\. Expired\/TimedOut\/UncertainCrash "missed"\./);
  assert.match(brief,/reply tables assume commits and successful reads/i);
  const detail=tableLines(report,plan.digest).join("\n");
  assert.match(detail,/Saved "saved " \+ reply \(Saved, final\)/);
  assert.match(detail,/Expired\/TimedOut\/UncertainCrash "missed" \(Missed, final\)/);
  assert.equal(report.rows[0].samples.length,6);
});

test("a stale copied detail also hides its label, leaving other replies intact",async t=>{
  const text=readFileSync(join(import.meta.dirname,"../auto-holdout/field/pickup/app.gamma"),"utf8");
  const {run,plan}=build(t,text),result=await run();
  const release=()=>checkedTables(result,plan.digest).filter(c=>c.operation==="Locker.release");
  assert.deepEqual(release().map(c=>c.field.to),[["label"],["detail"]]);
  const detail=release()[1].entries.find(e=>e.event.endsWith("::Released"));
  const copied=detail.cells.find(c=>c.text);
  assert.equal(copied.text.source,"input.slip");
  copied.text.source="input.slot.bay";
  assert.deepEqual(release(),[]);
  assert(checkedTables(result,plan.digest).some(c=>c.operation==="Locker.history"));
});

test("the starter keeps the reply assumptions alongside the graph warning",t=>{
  const text=readFileSync(join(import.meta.dirname,"../../compiler/starter/main.gamma"),"utf8");
  const {dir,file}=build(t,text);
  const brief=execFileSync(gamma,["review",file,"--brief","--out",join(dir,"review")],{encoding:"utf8",timeout:90000});
  assert.match(brief,/Printed reply\. TimedOut\/UncertainCrash "Looking up label"/);
  assert.match(brief,/Graph samples omit executable guards\. Reply tables assume commits and successful reads/);
  assert(brief.trimEnd().split("\n").every(line=>line.length<=128));
});

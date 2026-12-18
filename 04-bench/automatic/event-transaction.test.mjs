import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {ContractError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {decideEarly} from "../../compiler/bin/model/early-input-run.mjs";
import {eventRules,checkedRules,replayEvent} from "../../compiler/bin/model/event-replay.mjs";
import {eventJobs,eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {addEventRules} from "../../compiler/bin/model/event-brief.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=x=>readFileSync(resolve(import.meta.dirname,"..",x),"utf8");
const payout=read("exp2-payout/payout.gamma"), approval=read("exp2-payout/approval.gamma");
const scheduler=read("exp1-scheduler/scheduler.gamma");

// Inspect the operands, not the freshly allocated scalar name.
function pieces(plan,id) {
  assert.ok(id);
  const join=plan.joins.find(([result])=>result===id);
  if (join) return join.slice(1).flatMap(next=>pieces(plan,next));
  return [plan.strings[id]??id];
}

async function fixture(t,source,helper=approval) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-transaction-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,source);
  writeFileSync(join(dir,"approval.gamma"),helper);
  const plan=inductionPlan(bin,file,undefined,{events:true}), p=await enforcedProgram(bin,file);
  const report=await eventRules(bin,file,plan.digest);
  const rows=checkedRules(JSON.parse(JSON.stringify(report)),plan.digest);
  const text=eventRuleLines(report,plan.digest).join("\n");
  return {file,plan,p,report,rows,text};
}

test("payout proves a typed approval condition and checks both FIFO orders",async t=>{
  const {file,plan,rows,text,report}=await fixture(t,payout);
  assert.equal(rows.length,2,report.error);
  const [accept,retry]=rows;
  assert.match(text,/input.sig = "sig:" \+ start.req \+ ":" \+ input.who/);
  assert.match(text,/Executable guards can reject/);
  assert.ok(text.split("\n").every(line=>line.length<=126));
  for (const field of ["next.key","sent.key"]) assert.ok(text.includes(field+' = "payout:" + start.req'));
  const ordinary=inductionPlan(bin,file);
  const route=p=>eventJobs(p)[0].routes.find(r=>r.to==="Paying");
  for (const p of [ordinary,plan]) {
    const h=p.handlers.find(h=>h.from==="WaitingApproval" && h.event==="Approve");
    const issued=route(p), key=issued.updates["saved.key"];
    assert.equal(issued.sends[0].fields["sent.key"],key);
    assert.deepEqual(pieces(p,key),["payout:",h.vars["start.req"]]);
  }
  const broken=structuredClone(accept.claim.cells);
  broken.find(c=>c.queue).values.find(v=>v.field==="sent.key").value.word[2][0]="another:";
  assert.throws(()=>proveCases(plan,eventJobs(plan)[0],broken),/Unregistered appended/);
  assert.match(text,/Approve → WaitingApproval, then Approve → Paying/);
  assert.equal(accept.complete,true);
  assert.equal(accept.replays.length,2);
  for (const e of accept.replays) {
    const [first,second]=e.batch.before;
    assert.deepEqual(e.batch.order.slice(1).map(s=>s.input),[first,second]);
    const valid=x=>x.who!=="" && x.epoch>0 && x.sig==="sig:"+e.context.req+":"+x.who;
    const yes=valid(first.payload);
    assert.notEqual(yes,valid(second.payload));
    assert.equal(e.decision,1);
    assert.equal(e.batch.order[1].next.tag,yes?"Paying":"WaitingApproval");
    assert.equal(e.batch.order[2].ignored,yes);
    assert.equal(e.state.tag,"Paying");
    assert.deepEqual(e.batch.attempts.map(a=>a.status),["Settled","Settled","Pending"]);
    assert.equal(e.batch.inbox.length+e.timers.length,0);
    assert.equal(e.state.value.key,"payout:"+e.context.req);
  }
  const [early,late]=retry.examples.toSorted((a,b)=>a.inputs.at(-1).atMs-b.inputs.at(-1).atMs);
  for (const x of [early,late]) {
    assert.equal(x.inputs.at(-1).event.payload.at,15000);
    assert.equal(x.inputs.at(-2).atMs,10000);
    const fired=x.batch.alarms.at(-1);
    assert.deepEqual([fired.id,fired.name,fired.due,fired.status],[x.inputs.at(-1).event.timerId,"RetryNow",15000,"Fired"]);
  }
  assert.equal(late.inputs.at(-1).atMs,late.prior.value.safeUntil);
  assert.equal(late.state.tag,"NeedsReconciliation");
  assert.equal(late.request,undefined);
  assert.equal(early.request.kind,"Bank.bank_payout");
  assert.equal(early.request.payload.key,early.prior.value.key);
  assert.equal(early.state.value.attempts,early.prior.value.attempts+1);
  for (const change of [
    r=>r.replays.pop(),r=>r.replays[0].batch.order.reverse(),r=>r.replays[0].batch.before.pop(),
    r=>r.replays[0].decision++,r=>r.examples.pop(),r=>r.claim.boundary.guarded=false,
  ]) {
    const broken=structuredClone(report);
    change(broken.rows[0]);
    assert.deepEqual(checkedRules(broken,plan.digest).map(r=>r.event),["RetryNow"]);
  }
});

test("a text expression needs exact operand order and can have collisions",async t=>{
  for (const reverse of [false,true]) {
    const helper=reverse ? approval.replace('"sig:" + req + ":" + who','"sig:" + who + ":" + req') : approval;
    const {plan,rows,text}=await fixture(t,payout,helper);
    const {cells}=rows[0].claim, h=eventJobs(plan)[0];
    assert.equal(text.includes('"sig:" + input.who + ":" + start.req'),reverse);
    for (const [req,who] of [["A:B","C"],["A","B:C"],["🍵","雪"],["",""]]) {
      for (const sig of ["sig:A:B:C","sig:"+req+":"+who,"sig:"+who+":"+req,"sig:"]) {
        const input={sig,who,epoch:1}, start={req};
        assert.equal(matchesCondition(cells[0].condition,{input,start}),
          !!who && sig==="sig:"+(reverse ? who+":"+req : req+":"+who));
      }
    }
    const changed=JSON.parse(JSON.stringify(cells).replace('"sig:"','"sig2:"'));
    assert.throws(()=>proveCases(plan,h,changed),/Invalid or unsupported/);
    const bad=structuredClone(cells);
    bad[0].values.find(v=>v.field==="sent.token.req").value.key="input.who";
    assert.throws(()=>proveCases(plan,h,bad),/Incomplete or conflicting/);
    const broken={...plan,joins:[...plan.joins,plan.joins[0]]};
    assert.throws(()=>proveCases(broken,h,cells),/Ambiguous text atom/);
  }
});

test("a failing payment guard rolls back both approvals, the trigger and the new command",async t=>{
  const source=payout.replace("approval.req == req","approval.req != req");
  const {plan,p,rows,report,text}=await fixture(t,source);
  assert.deepEqual(rows,[]);
  assert.match(text,/Open · WaitingApproval · Approve .*one SQLite trial, authorized_payment .*blocked Bank.bank_payout/);
  assert.doesNotMatch(text,/Proved/);
  const stale=structuredClone(report);
  stale.rows[0].refusal.inputs.pop();
  assert.deepEqual(eventRuleLines(stale,plan.digest),[]);
  assert.ok(report.rows.every(r=>r.status==="open" && r.gaps.includes("ContractError")));
  for (const changed of [
    {...p,checks:{...p.checks,rows:p.checks.rows.slice(1)}},
    {...p,layout:{...p.layout,rules:[]}},
    {...p,info:{...p.info,ignoredEnforcements:1}},
  ]) assert.throws(()=>eventRule(plan,changed,eventJobs(plan)[0]),/guard coverage/);

  // Independent execution, with real request generations from SQLite.
  const trace=[], store=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>7,
    onTrace:x=>trace.push(x)});
  t.after(()=>store.close());
  const send=e=>store.dispatchEvent(p.machine,"id",e);
  store.createInstance(p.machine,"id",{req:"A",amount:50});
  const [a,b]=store.claimPendingOutbox("id",7);
  const pass=({kind,attemptId,claimGen})=>send({kind:kind+"::Pass",attemptId,claimGen});
  pass(a);
  for (const sig of ["bad","sig:A:Bob"]) assert.equal(send({kind:"Approve",eventId:sig,
    payload:{sig,who:"Bob",epoch:2}}).deferred,true);
  const snapshot=()=>["envelopes","consumed_events","outbox","timers","deferred_inbox"]
    .map(table=>store.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
  const before=snapshot(), count=trace.length;
  assert.equal(before.at(-1).length,2);
  assert.throws(()=>pass(b),ContractError);
  assert.deepEqual(snapshot(),before);
  assert.equal(trace.length,count);
  assert.equal(store.getState("id").state.tag,"Checking");
});

test("scheduler covers the fixed target and the invisible re-deferral of both payloads",async t=>{
  const {plan,rows,text}=await fixture(t,scheduler);
  assert.match(text,/next.target = ToTimedOut/);
  const [{claim,replays}]=rows;
  const late=replays.find(e=>e.state.tag==="Draining"), soon=replays.find(e=>e.state.tag==="Running");
  assert.equal(late.request.kind,"ChildRuntime.cancel_child");
  assert.equal(soon.request.kind,"ChildRuntime.run_child");
  assert.equal(late.batch.inbox.length,0);
  assert.equal(soon.batch.inbox.length,2);
  assert.deepEqual(soon.batch.before,soon.batch.inbox);
  assert.ok(late.batch.order.slice(1).every(s=>s.ignored && !s.deferred));
  assert.ok(soon.batch.order.slice(1).every(s=>s.deferred));
  assert.notDeepEqual(late.batch.before[0],late.batch.before[1]);
  for (const tag of ["ToCancelled",undefined]) {
    const cells=structuredClone(claim.cells);
    cells.find(c=>c.tags).tags[0].tag=tag;
    assert.throws(()=>proveCases(plan,eventJobs(plan)[0],cells),/Changed enum/);
  }
  const h=structuredClone(eventJobs(plan)[0]);
  const u=h.routes.find(r=>r.to==="Draining").updates;
  delete u[Object.keys(u).find(k=>k.includes(".#is_"))];
  assert.throws(()=>proveCases(plan,h,claim.cells),/ambiguous enum/);
});

for (const [label,edit] of [
  ["reverse",xs=>xs.reverse()],["lose",xs=>xs.slice(1)],["repeat",xs=>[xs[0],xs[0]]],
]) test("a store cannot "+label+" inert inputs and confirm the same final state",async t=>{
  // Only the ignored pair. State, timers, command, event kinds and
  // even the number of emitted traces stay the same for a reversal.
  const proto=SqliteGammaStore.prototype, take=proto.takeDeferredInTx;
  let hit=false;
  proto.takeDeferredInTx=function(id) {
    const xs=take.call(this,id);
    if (xs.length!==2 || this.getState(id).state.tag!=="Draining") return xs;
    hit=true;
    return edit(xs);
  };
  try {
    const {report,rows}=await fixture(t,scheduler);
    assert.ok(hit);
    assert.equal(report.status,"disagreement",report.error);
    assert.deepEqual(rows,[]);
    if (label!=="lose") assert.match(report.error,/input order/);
  } finally { proto.takeDeferredInTx=take; }
});

const gallery=`module Gallery
version 1
event { Frame { caption: String, submit: Bool } Open }
external Printer {
  send print(caption: String, timeout: Duration) -> Ready | TimedOut | UncertainCrash
}
states v1 { Closed Desk InFlight terminal Done terminal Stopped }
machine Gallery uses Printer {
  init() => enter Closed
  state Closed {
    defer Frame
    on Open => enter Desk
  }
  state Desk {
    ignore Open
    on Frame(f) => if f.submit {
      send Printer.print(f.caption, timeout: 1s)
      enter InFlight
    } else { stay Desk }
  }
  state InFlight after 3s => Cutoff {
    ignore Open
    on Frame(f) => enter Stopped
    on Cutoff => enter Stopped
    on Printer.print::{Ready | TimedOut | UncertainCrash} => enter Done
  }
}`;

test("a later input can retire the command and alarm from a proved decision before commit",async t=>{
  const {rows,p,text,report,plan}=await fixture(t,gallery);
  // Without the caveat about the later replay this would look like
  // an ordinary two-way choice with a durable command and a timer.
  assert.deepEqual(addEventRules({eventRules:report},plan.digest,[],8),[]);
  const [{claim,examples,replays}]=rows;
  assert.match(text,/Frame → InFlight, then Frame → Stopped/);
  const retired=replays.find(e=>e.request);
  assert.equal(retired.decision,1);
  assert.equal(retired.batch.order[1].next.tag,"InFlight");
  assert.equal(retired.request.status,"Cancelled");
  assert.equal(retired.state.tag,"Stopped");
  assert.deepEqual(retired.timers,[]);
  assert.deepEqual(retired.batch.alarms,[{id:1,owner:"sample",name:"Cutoff",due:3000,status:"Cancelled"}]);
  const direct=examples.find(e=>e.request);
  assert.equal(direct.request.status,"Pending");
  assert.equal(direct.timers[0].name,"Cutoff");
  const path=[];
  for (const input of retired.inputs) path.push(decideEarly(p,path.at(-1)?.frame,input));
  for (const position of [0,2,3]) await assert.rejects(replayEvent(p,path,claim,position));
  for (const change of [
    c=>delete c.boundary,
    c=>c.cells.find(x=>x.queue).arm.delayMs++,
    c=>c.cells.find(x=>x.queue).to="Stopped",
    c=>delete c.cells.find(x=>x.queue).queue,
  ]) {
    const altered=structuredClone(claim);
    change(altered);
    await assert.rejects(replayEvent(p,path,altered,1),/decision boundary|entry or alarm|exit differs/);
  }
});

test("a wrong payment binding is visible even if its guard is changed to agree",async t=>{
  const changed=payout.replace('let key = "payout:" + req','let key = "payout:" + a.who');
  const refused=await fixture(t,changed);
  assert.equal(refused.rows.length,0);
  assert.ok(refused.report.rows[0].gaps.includes("ContractError"));
  const aligned=changed.replace('units == amount && bank_key == "payout:" + req',
    'units == amount && bank_key == "payout:" + approval.approver');
  const {rows,text,report}=await fixture(t,aligned);
  const [row]=rows;
  assert.equal(row.event,"Approve");
  assert.ok(text.includes('sent.key = "payout:" + input.who'));
  const e=row.examples.find(e=>e.request);
  assert.equal(e.request.payload.key,"payout:"+e.inputs.at(-1).event.payload.who);
  assert.notEqual(e.request.payload.key,"payout:"+e.context.req);
  // The unchanged lookup rule rejects this payment key on the retry prefix.
  assert.equal(report.rows[1].status,"open");
  assert.ok(report.rows[1].gaps.includes("ContractError"));
});

test("a direct request argument preserves both the exact prefix and suffix",async t=>{
  const source=gallery.replace("Printer.print(f.caption,",'Printer.print("proof:" + f.caption + ":sheet",');
  const {text,rows}=await fixture(t,source);
  assert.ok(text.includes('sent.caption = "proof:" + input.caption + ":sheet"'));
  for (const e of [...rows[0].examples,...rows[0].replays]) if (e.request) {
    const x=e.batch.order[e.decision].input;
    assert.equal(e.request.payload.caption,"proof:"+x.payload.caption+":sheet");
  }
});

test("a missing retired timer must fail even when the active set is right",async t=>{
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let removed=0;
  proto.dispatchEvent=function(...args) {
    const result=dispatch.apply(this,args);
    if (result.state.tag==="Stopped")
      removed+=this.db.prepare("DELETE FROM timers WHERE status='Cancelled'").run().changes;
    return result;
  };
  try {
    const {report,rows}=await fixture(t,gallery);
    assert.equal(removed,1);
    assert.equal(report.status,"disagreement",report.error);
    assert.match(report.error,/alarm history/);
    assert.deepEqual(rows,[]);
  } finally { proto.dispatchEvent=dispatch; }
});

const proposal=read("exp7-pi/proposal.gamma");
const expression='"after:" + items.first + "," + items.second';
async function delayed({p,rows:[{claim,examples}]},first,second) {
  const inputs=structuredClone(examples[0].inputs);
  inputs.find(i=>i.event?.kind==="Tools.review::Checked").event.payload={first,second};
  const path=[];
  for (const input of inputs) path.push(decideEarly(p,path.at(-1)?.frame,input));
  const e=await replayEvent(p,path,claim);
  assert.deepEqual(e.state,{tag:"Recording",value:{first,second}});
  assert.equal(e.request.kind,"Tools.finish");
  return e.request.payload.text;
}

test("the timer sends exactly the helper's append, even when a separator hides different inputs",async t=>{
  const original=await fixture(t,proposal);
  const {plan,file,rows,text}=original;
  assert.match(text,/sent\.text = "after:" \+ saved\.first \+ "," \+ saved\.second/);
  assert.deepEqual(rows[0].claim.cells[0].unknown,[]);
  const source=p=>p.handlers.find(h=>h.event==="Elapsed").routes[0].sends[0];
  for (const p of [inductionPlan(bin,file),plan]) {
    const {vars}=p.handlers.find(h=>h.event==="Elapsed");
    assert.deepEqual(pieces(p,source(p).fields["sent.text"]),["after:",vars["saved.first"],",",vars["saved.second"]]);
  }
  const cells=structuredClone(rows[0].claim.cells);
  cells[0].values.find(v=>v.field==="sent.text").value.word[2][2]=";";
  assert.throws(()=>proveCases(plan,eventJobs(plan)[0],cells),/Unregistered appended/);
  assert.equal(await delayed(original,"a,b","c"),"after:a,b,c");
  assert.equal(await delayed(original,"a","b,c"),"after:a,b,c");
  assert.equal(await delayed(original,"𐌰",""),"after:𐌰,");
  const reversed=await fixture(t,proposal.replace(expression,'"after:" + items.second + "," + items.first'));
  assert.match(reversed.text,/sent\.text = "after:" \+ saved\.second \+ "," \+ saved\.first/);
  assert.equal(await delayed(reversed,"a,b","c"),"after:c,a,b");
});

test("a choice between appends cannot borrow a formula from either arm",async t=>{
  const changed=proposal.replace(expression,'if items.first == "" { "no:" + items.second } else { '+expression+' }');
  const result=await fixture(t,changed);
  assert.deepEqual(result.rows[0].claim.cells[0].unknown,["sent.text"]);
  assert.doesNotMatch(result.text,/sent\.text =/);
  assert.equal(await delayed(result,"","b"),"no:b");
  assert.equal(await delayed(result,"a","b"),"after:a,b");
});

test("changing a helper result in the outbox invalidates the timer account",async t=>{
  const proto=SqliteGammaStore.prototype,original=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args){
    original.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.text','other') "+
      "WHERE kind='Tools.finish'").run().changes;
  });
  const {rows,report}=await fixture(t,proposal);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(rows,[]);
});

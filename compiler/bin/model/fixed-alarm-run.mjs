// Search is bounded and supplies examples only. It never certifies a
// negative answer. The ordinary build reopens a real file after every
// commit. No worker pump or adapter runs during these prefixes.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ContractError,createRunner,sameValue as same,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {and} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {examples} from "./sample-values.mjs";
import {fault,inputsFor} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const startMs=37;
const bounds={...prefixLimits,startMs,steps:4,perGoal:3,paths:12,goals:12,assignments:8,frontier:96};
const id="wait";
function dates(claim,state) {
  const get=k=>observed({saved:state.value},k);
  return Object.fromEntries(claim.dates.map(({key,marker})=>[key,marker && get(marker)===false?null:get(key)]));
}
function decide(p,previous,input,i) {
  if (input.event && !input.event.attemptId) input={...input,event:{...input.event,eventId:"caller-"+i}};
  try { return decideEarly(p,previous,input); }
  catch (e) { if (!fault(e) && !(e instanceof ContractError)) throw e; }
}

function staying(p,claim) {
  const kinds=new Set([...claim.routes.filter(r=>r.kind==="stay").map(r=>r.event),...claim.ignored]);
  const sample={...p,onSampleTrap(){}};
  for (const init of examples(sample,["record",p.layout.args],8)) {
    const first=decide(p,undefined,{atMs:startMs,init});
    if (!first) continue;
    for (const kind of kinds) {
      if (!p.machine.inputs.events.has(kind)) continue;
      for (const payload of examples(sample,p.layout.events[kind],8,[first.frame.context])) {
        const event={kind,...payload!==undefined && {payload}};
        const second=decide(p,first.frame,{atMs:startMs+1,event},1);
        if (second?.frame.state.tag!==claim.state) continue;
        const third=decide(p,second.frame,{atMs:startMs+2,event},2);
        return third?.frame.state.tag===claim.state?[first,second,third]:[first,second];
      }
    }
    // Some programs have no caller that can remain in this state.
    return [first];
  }
}

function counterexample(p,plan,claim,issues) {
  const caller=k=>p.machine.inputs.events.has(k);
  const reply=k=>p.machine.inputs.replies.has(k) && !/::(TimedOut|Expired|UncertainCrash)$/.test(k);
  const goals=issues.filter(t=>caller(t.h.event) || reply(t.h.event));
  if (!goals.length) return;
  // Prefer a later clock. An immediate reset may change only the ID.
  const later=goals.map(t=>({...t,goal:and([t.goal,"(> "+t.h.vars.now+" "+startMs+")"])}));
  const gaps=new Set(), search={explored:{assignments:0}};
  let remaining=128;
  function visit(steps,path) {
    const i=path.length,s=steps[i],frame=path.at(-1)?.frame;
    const answer=reply(s.event) && i+1===steps.length;
    if (s.from!==(frame?.state.tag??null) || i && !caller(s.event) && !answer) return;
    for (const input of inputsFor(p,s,frame,gaps)) {
      if (--remaining<0) return;
      // At most one scripted ordinary reply, as the last input. Require
      // the matching command to be dispatchable after reopening, before
      // any due timer or expiry, with the reply inside the timeout.
      if (answer) {
        const cmd=frame.pending.find(c=>c.attemptId===input.event.attemptId);
        if (!cmd || frame.timers.some(t=>t.due<=frame.now) ||
            frame.pending.some(c=>c.safeUntilMs!=null && c.safeUntilMs<=frame.now) ||
            input.atMs-frame.now>=cmd.timeoutMs) continue;
        input.claimAtMs=frame.now;
      }
      const step=decide(p,frame,input,i);
      if (!step) continue;
      const next=[...path,step], state=step.frame.state;
      if (i && state.tag===claim.state && (step.entries[0] ||
          !same(dates(claim,state),dates(claim,path[0].frame.state)))) return next;
      if (i+1<steps.length) {
        const found=visit(steps,next);
        if (found) return found;
      }
    }
  }
  for (const {steps} of proposals(plan,[...later,...goals],search,gaps,bounds)) {
    const found=visit(steps,[]);
    if (found) return found;
    if (remaining<=0) return;
  }
}

// Derive IDs and dates from entry instructions and decision clocks,
// independently of the database's timer list and wake planner. Check
// cancelled rows too. Replacing a row at the same date is observable.
function replay(p,plan,claim,path,dbPath) {
  let now=path[0].input.atMs,boot=0,store,runner;
  const timers=[],reopened=[],ids=[];
  function open() {
    store=new SqliteGammaStore({dbPath,bootId:"boot-"+(++boot),nowMs:()=>now,exclusiveRecovery:true});
    store.upgrade(p.machine);
    runner=createRunner(p.machine,store,{});
  }
  function inspect(step) {
    const {state,context}=step.frame;
    const saved=runner.getState(id)?.state;
    const rows=store.db.prepare("SELECT timer_id AS timerId, name, due_at_ms AS dueAtMs, status FROM timers ORDER BY timer_id").all();
    const events=store.db.prepare("SELECT event_id FROM consumed_events ORDER BY rowid").all();
    checkEarly(!store.db.isTransaction && same(saved,state) && same(store.getContext(id),context) &&
      same(events.map(e=>e.event_id),ids),"SQLite changed the wait, caller IDs or context");
    checkEarly(same(timers,rows),"SQLite alarm IDs, dates or retirement differ");
    const due=rows.filter(t=>t.status==="Active" && t.dueAtMs<=now)
      .map(({timerId,name,dueAtMs})=>({instanceId:id,timerId,name,dueAtMs}));
    checkEarly(same(due,store.findDueTimers(id,now)),"SQLite due alarm differs");
    const alarm=rows.find(t=>t.status==="Active");
    if (saved.tag!==claim.state) return {atMs:now,state:saved.tag};
    const values=dates(claim,saved);
    checkEarly(alarm?.name===claim.alarm && Object.values(values).every(v=>v===null || Number.isSafeInteger(v)),
      "Missing initial alarm or saved date");
    return {atMs:now,state:saved.tag,timerId:alarm.timerId,dueAtMs:alarm.dueAtMs,dates:values,ready:!!due.length};
  }
  try {
    open();
    for (const [i,step] of path.entries()) {
      const {input,frame,entries}=step;
      if (input.claimAtMs!==undefined) {
        const {kind,attemptId,claimGen,payload}=input.event;
        const [op,tag]=kind.split("::");
        const claims=store.claimPendingOutbox(id,now,p.machine.protocol.command);
        const matched=claims.find(c=>c.kind===op && c.attemptId===attemptId && c.claimGen===claimGen);
        checkEarly(now===input.claimAtMs && matched && store.ownsClaim(matched),"SQLite reply claim differs");
        const reply={tag,...payload!==undefined && {value:payload}};
        p.machine.protocol.reply(op,reply);
        p.machine.protocol.exchange(op,matched.payload,store.getContext(id),reply);
      }
      now=input.atMs;
      if (input.event?.eventId) ids.push(input.event.eventId);
      const result=input.init?runner.create(id,input.init):runner.dispatch(id,input.event);
      checkEarly(result.accepted && !result.duplicate && !result.deferred && entries.length===1,
        "Expected one committed decision in SQLite");
      if (entries[0]) {
        for (const t of timers) if (t.status==="Active") t.status="Cancelled";
        const timer=plan.entryTimers.find(t=>t.state===frame.state.tag);
        if (timer) timers.push({timerId:timers.length+1,name:timer.event,dueAtMs:now+timer.delayMs,status:"Active"});
      }
      inspect(step);
      store.close();
      store=undefined;
      if (i+1===path.length) {
        // Even once overdue the alarm is merely ready. Do not dispatch it.
        const due=timers.find(t=>t.status==="Active")?.dueAtMs;
        if (Number.isSafeInteger(due+17)) now=Math.max(now,due+17);
      } else now=path[i+1].input.claimAtMs??path[i+1].input.atMs;
      open();
      reopened.push(inspect(step));
    }
  } finally { store?.close(); }
  const before=reopened[0],after=reopened.at(-1);
  checkEarly(before.state===claim.state && after.state===claim.state,"Different opening or final wait");
  const changed=claim.dates.map(d=>d.key).filter(k=>before.dates[k]!==after.dates[k]);
  const example={inputs:path.map(s=>s.input),reopened};
  if (before.timerId!==after.timerId || changed.length) example.change={
    event:path.at(-1).input.event.kind,before,after,dates:changed};
  return example;
}

export function tryAlarm(p,fresh,plan,claim,issues) {
  const path=issues.length?counterexample(p,plan,claim,issues):staying(p,claim);
  if (!path) return;
  const dir=mkdtempSync(join(tmpdir(),"gamma-fixed-alarm-"));
  try {
    const example=replay(fresh,plan,claim,path,join(dir,"wait.sqlite"));
    checkEarly(!!example.change===!!issues.length,"SQLite contradicts the initial alarm rule");
    return example;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

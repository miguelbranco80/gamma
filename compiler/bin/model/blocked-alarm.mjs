// Fix one reachable refused checkpoint, leaving the dispatch clock free.
// The worker must recover abandoned claims *before* the timer, but cannot
// claim Pending rows until the timer commits. A competing claim keeps the
// worker question open even if this decision alone could never pass.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {alarmReplay} from "./blocked-alarm-run.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {linkedRequest,requestChecks} from "./event-admission.mjs";
import {payloadObligation} from "./event-multiple-payload.mjs";
import {multipleProof} from "./event-multiple-proof.mjs";
import {checkedJointRefusals} from "./event-multiple.mjs";
import {requestPins} from "./event-requests.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {cells} from "./guard-terms.mjs";
import {wordTable} from "./guard-words.mjs";
import {and} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {query} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {solve} from "./source-prefix.mjs";

const ask=script=>solve(script,{bytes:4<<20});
const stamp=({evidence,...report})=>hash(JSON.stringify(report));

function clocks(plan,h,p,checks,refusal,first) {
  const {claim}=multipleProof(plan,p,h);
  const {inputs,commands,prior,active,mask,rule,site}=refusal, last=inputs.at(-1), {atMs}=last;
  const {now,...fixed}=h.vars, [{sends,when}]=h.routes;
  const payload=rule.error==="RefinementError", group=sends.filter((_,i)=>active.includes(i));
  requireThat(claim.timer && !claim.outside && now && h.shape.now==="Instant" &&
    prior.tag===h.from && last.event.kind===h.event && last.event.timerId &&
    Number.isSafeInteger(atMs) && atMs>=0 && atMs<Number.MAX_SAFE_INTEGER &&
    same(active,claim.activations.find(a=>a.mask===mask)?.sites) &&
    active.includes(site) && sends[site].operation===rule.operation &&
    (payload ? active[refusal.allocated.length-1]===site :
      same(group.map(s=>s.operation),commands.map(c=>c.kind)) &&
      p.layout.rules.some(g=>g.name===rule.name && g.line===rule.line &&
        g.operation===rule.operation && !g.reply && !g.from)),"Incomplete timer refusal");
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  // Number concrete text atoms before translating any guard literals.
  const pins=requestPins({...h,vars:fixed},refusal,strings).decision;
  const observed=!payload && requestPins(h,refusal,strings,group).all;
  if (typeof rule.value==="string" && !strings.includes(rule.value)) strings.push(rule.value);
  const context=cells("context",plan.context,h.vars);
  const parts=sends.map((s,i)=>linkedRequest(checks,s,context,strings,i));
  requireThat(context.size===Object.keys(plan.context).length && parts.every((part,i)=>
    new Set(part.linked).size===context.size+Object.keys(sends[i].shape).length),"Missing timer request inputs");
  const source=and([h.domain,h.valid,when,pins,"(<= "+atMs+" "+now+" "+Number.MAX_SAFE_INTEGER+")"]);
  const guards=(parts.some(q=>q.joined)?wordTable(strings):"")+parts.map(q=>q.header).join("");
  const header=plan.smt+"; "+plan.digest+" · "+h.from+" + "+h.event+" L"+h.line+"\n"+guards;
  let match;
  if (payload) {
    // Rebuild the first failing evaluation, including prior evaluations.
    // There is no command list, and no earlier guard need have passed.
    match=payloadObligation({plan,h,guards,strings,parts},p,active,site,first.call,first.error);
    check(match && same(match.rule,rule) && match.field===refusal.field,"Changed alarm argument failure");
  } else {
    const failed=and([...active.filter(i=>i<site).map(i=>parts[i].condition),
      ...active.map(i=>parts[i].typed),parts[site].denied]);
    const original=and([source,observed,failed,...sends.map((s,i)=>active.includes(i)?s.when:"(not "+s.when+")")]);
    match={text:header+"; Match the rejected commands.\n"+query(original),expected:["sat"]};
  }
  // Every real commit needs every active payload and guard to pass. No
  // sampled requests, sites, masks or earlier successes restrict the clock.
  const pass=and([source,...sends.map((s,i)=>"(=> "+s.when+" "+parts[i].condition+")")]);
  const script=match.text+"; "+JSON.stringify({vars:h.vars,strings,rule,alarm:last.event})+"\n"+
    "; Can the same checkpoint admit every active request?\n"+query(pass);
  const expected=ask(script).split("\n");
  requireThat(expected.length===match.expected.length+1 && expected.every(x=>x==="sat" || x==="unsat"),
    "Incomplete alarm time check");
  check(same(expected.slice(0,-1),match.expected),"The observed timer rejection is missing from the projection");
  if (expected.at(-1)==="unsat") return {status:"blocked",atMs:atMs+1,script,expected};
  const later=and([pass,"(> "+now+" "+atMs+")"]);
  const answer=ask(header+"(assert "+later+")\n(check-sat)\n(get-value ("+now+"))\n");
  requireThat(answer.startsWith("sat\n"),"No later dispatch candidate");
  const candidate=model({variables:[{id:now,field:"atMs",type:"number"}]},answer.slice(4)).atMs;
  const trial=script+"; Proposed later delivery of that same timer\n"+query(and([later,"(= "+now+" "+candidate+")"]));
  expected.push("sat");
  requireThat(candidate>atMs && same(ask(trial).split("\n"),expected),"Unconfirmed retry time");
  return {status:"later",atMs:candidate,script:trial,expected};
}

export async function blockedAlarms(compiler,file,digest,multiple,out) {
  const rows=[], report={status:"analyzed",digest,rows,
    scope:"One rejected timer per example. At a blocked checkpoint no safe dispatch clock from that rejection onward admits every active request's payload and guards. Pending work waits behind the alarm even though wake returns RunnableNow. A later row records one successful timer commit.",
    limits:"Ordinary pump order, atomic rollback, nondecreasing safe integer clocks and no intervening input, recovery, upgrade or other worker. Trust the source translation, Z3 and runtime. No claim about subsequent replies or progress."};
  try {
    const jobs=checkedJointRefusals(multiple,digest).filter(({refusal:r})=>
      ["ContractError","RefinementError"].includes(r.rule.error) && r.inputs.at(-1).event?.timerId);
    if (!jobs.length) return;
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const p=await enforcedProgram(compiler,file), fresh=await enforcedProgram(compiler,file,p);
    const checks=requestChecks(compiler,file,plan,{allRequests:true});
    guardCoverage([p,p],checks,{allRequests:true});
    for (const {state,event,refusal} of jobs) {
      const row={state,event,mask:refusal.mask,refusal,status:"open"};
      rows.push(row);
      try {
        const h=plan.handlers.find(h=>h.from===state && h.event===event);
        const result=await alarmReplay(p,fresh,refusal,trial=>clocks(plan,h,p,checks,refusal,trial));
        const {script,expected,...evidence}=result;
        if (script) {
          const proof={digest:hash(script),expected};
          if (out) {
            proof.file="blocked-alarm-"+rows.length+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          row.proof=proof;
        }
        Object.assign(row,evidence);
      } catch (e) {
        if (e instanceof RequestMismatch || e instanceof CoverageError) throw e;
        row.reason=e.message.slice(0,160);
      }
    }
    return {...report,evidence:stamp(report)};
  } catch (e) {
    return {status:e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified",
      digest,error:e.message.slice(0,180)};
  }
}

function refused({rule,allocated,commands}) {
  if (rule?.error==="RefinementError")
    return commands===undefined && typeof rule.predicate==="string" && Array.isArray(allocated) &&
      allocated.every((id,i)=>Number.isSafeInteger(id) && id>0 && id===allocated[0]+i);
  return rule?.error==="ContractError" && allocated===undefined && Array.isArray(commands);
}

export function checkedAlarms(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
  return report.rows.filter(r=>{
    const {refusal,retry}=r, last=refusal.inputs.at(-1), blocked=r.status==="blocked";
    const payload=refusal.rule.error==="RefinementError", initial=payload?["sat","unsat","sat"]:["sat"];
    return (blocked || r.status==="later") && r.proof?.digest && r.image && !r.dispatched.length &&
      refused(refusal) && same(refusal.proof?.expected,initial) &&
      (!payload || refusal.field && refusal.active[refusal.allocated.length-1]===refusal.site) &&
      r.pending.every(q=>q.status==="Pending" && !q.claimGen) && same(retry?.input.event,last.event) &&
      retry.input.atMs===r.atMs && Number.isSafeInteger(r.atMs) && r.atMs>last.atMs && r.after &&
      (blocked ? r.image===r.after && refused(retry) : r.image!==r.after && !!retry.state && !retry.rule) &&
      same(r.proof.expected,[...initial,...(blocked?["unsat"]:["sat","sat"])]);
  });
}

export function alarmLines(e,short=false) {
  const {blockedAlarms:report}=e, digest=e.currentInduction?.digest;
  if (!report || !digest || report.digest!==digest || report.status!=="analyzed" ||
      report.evidence!==stamp(report)) return [];
  const sources=checkedJointRefusals(e.eventMultiple,digest);
  if (!report.rows.every(row=>sources.some(x=>x.state===row.state && x.event===row.event &&
      same(x.refusal,row.refusal)))) return [];
  const checked=checkedAlarms(report,digest);
  const lines=[];
  for (const r of checked) {
    const n=r.pending.length, {event,status,atMs,retry}=r;
    const waiting=n?" · "+n+" pending":"";
    if (status==="later") {
      lines.push(event+" · on retry at "+atMs+" ms the same alarm committed in "+retry.state.tag+".");
    } else {
      lines.push("Retrying later cannot unblock "+event+" at this unchanged checkpoint"+waiting+".");
    }
    if (short) continue;
    const last=r.refusal.inputs.at(-1);
    lines.push("  Timer #"+last.event.timerId+" rejected at "+last.atMs+" ms. Reopened SQLite and retried at "+atMs+" ms.");
    if (r.refusal.rule.error==="RefinementError")
      lines.push("  Request "+(r.refusal.site+1)+" "+r.refusal.rule.operation+" failed the "+r.refusal.rule.name+
        " check on "+r.refusal.field+" before command validation.");
    if (status==="blocked") {
      const reason=retry.rule.error==="RefinementError" ? "The retry failed the "+retry.rule.name+
        " check before command validation." : retry.rule.name+" rejected the retry.";
      lines.push("  "+reason+" The worker still reports RunnableNow and handed off nothing.");
    } else lines.push("  Adapter calls after the commit · "+(retry.calls.map(x=>x.kind).join(", ")||"none")+".");
  }
  if (!short) {
    for (const row of report.rows) if (row.status==="open")
      lines.push(row.event+" · alarm retry open · "+row.reason);
    if (checked.length) lines.push("  Assumes ordinary pump order, a nondecreasing clock and no intervening input, claim or upgrade.");
  }
  return lines;
}

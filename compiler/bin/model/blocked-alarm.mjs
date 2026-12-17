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

function clocks(plan,h,p,checks,refusal) {
  const {claim}=multipleProof(plan,p,h);
  const {inputs,commands,prior,active,mask,rule,site}=refusal, last=inputs.at(-1), {atMs}=last;
  const {now,...fixed}=h.vars, [{sends,when}]=h.routes;
  const group=sends.filter((_,i)=>active.includes(i));
  requireThat(claim.timer && !claim.outside && now && h.shape.now==="Instant" &&
    prior.tag===h.from && last.event.kind===h.event && last.event.timerId &&
    Number.isSafeInteger(atMs) && atMs>=0 && atMs<Number.MAX_SAFE_INTEGER &&
    same(active,claim.activations.find(a=>a.mask===mask)?.sites) &&
    same(group.map(s=>s.operation),commands.map(c=>c.kind)) &&
    active.includes(site) && sends[site].operation===rule.operation &&
    p.layout.rules.some(g=>g.name===rule.name && g.line===rule.line &&
      g.operation===rule.operation && !g.reply && !g.from),"Incomplete timer refusal");
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  // Number concrete text atoms before translating any guard literals.
  const pins=requestPins({...h,vars:fixed},refusal,strings).decision;
  const observed=requestPins(h,refusal,strings,group).all;
  const context=cells("context",plan.context,h.vars);
  const parts=sends.map((s,i)=>linkedRequest(checks,s,context,strings,i));
  requireThat(context.size===Object.keys(plan.context).length && parts.every((part,i)=>
    new Set(part.linked).size===context.size+Object.keys(sends[i].shape).length),"Missing timer request inputs");
  const source=and([h.domain,h.valid,when,pins,"(<= "+atMs+" "+now+" "+Number.MAX_SAFE_INTEGER+")"]);
  const failed=and([...active.filter(i=>i<site).map(i=>parts[i].condition),
    ...active.map(i=>parts[i].typed),parts[site].denied]);
  const original=and([source,observed,failed,...sends.map((s,i)=>active.includes(i)?s.when:"(not "+s.when+")")]);
  // No sampled requests, masks or accepted siblings constrain this test.
  const pass=and([source,...sends.map((s,i)=>"(=> "+s.when+" "+parts[i].condition+")")]);
  const header=plan.smt+"; "+plan.digest+" · "+h.from+" + "+h.event+" L"+h.line+"\n"+
    "; "+JSON.stringify({vars:h.vars,strings,rule,alarm:last.event})+"\n"+
    (parts.some(q=>q.joined)?wordTable(strings):"")+parts.map(q=>q.header).join("");
  const script=header+"; Match the rejected trial. Can the same checkpoint admit every active request?\n"+
    query(original)+query(pass);
  const expected=ask(script).split("\n");
  requireThat(expected.length===2 && expected.every(x=>x==="sat" || x==="unsat"),"Incomplete alarm time check");
  check(expected[0]==="sat","The observed timer rejection is missing from the projection");
  if (expected[1]==="unsat") return {status:"blocked",atMs:atMs+1,script,expected};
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
    scope:"One rejected timer per example. For blocked rows no safe dispatch clock from that rejection onward admits the alarm on the unchanged checkpoint. Pending work waits behind it even though wake returns RunnableNow. A later row records one successful timer commit.",
    limits:"Ordinary pump order, atomic rollback, nondecreasing safe integer clocks and no intervening input, recovery, upgrade or other worker. Trust the source translation, Z3 and runtime. No claim about subsequent replies or progress."};
  try {
    const jobs=checkedJointRefusals(multiple,digest).filter(({refusal:r})=>
      r.rule.error==="ContractError" && r.inputs.at(-1).event?.timerId);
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
        const result=await alarmReplay(p,fresh,refusal,()=>clocks(plan,h,p,checks,refusal));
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

export function checkedAlarms(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
  return report.rows.filter(r=>{
    const last=r.refusal.inputs.at(-1), blocked=r.status==="blocked";
    return (blocked || r.status==="later") && r.proof?.digest && r.image && !r.dispatched.length &&
      r.pending.every(q=>q.status==="Pending" && !q.claimGen) && same(r.retry?.input.event,last.event) &&
      r.retry.input.atMs===r.atMs && r.atMs>last.atMs && r.after &&
      (blocked ? r.image===r.after && !!r.retry.rule : r.image!==r.after && !!r.retry.state) &&
      same(r.proof.expected,blocked?["sat","unsat"]:["sat","sat","sat"]);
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
    if (status==="blocked")
      lines.push("  "+retry.rule.name+" rejected the retry. The worker still reports RunnableNow and handed off nothing.");
    else lines.push("  Adapter calls after the commit · "+(retry.calls.map(x=>x.kind).join(", ")||"none")+".");
  }
  if (!short) {
    for (const row of report.rows) if (row.status==="open")
      lines.push(row.event+" · alarm retry open · "+row.reason);
    if (checked.length) lines.push("  Assumes ordinary pump order, a nondecreasing clock and no intervening input, claim or upgrade.");
  }
  return lines;
}

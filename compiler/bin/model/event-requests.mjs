// Several guards can each admit a request, yet be incompatible on one
// decision. Share the source inputs, never the guards' private variables.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {checkEarly} from "./early-input-run.mjs";
import {linkedRequest} from "./event-admission.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {cells} from "./guard-terms.mjs";
import {and} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const ask=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const answers=text=>solve(text,{bytes:4<<20}).split("\n");

// Bind the independently replayed decision only in the final SAT query.
// It must match the send order, values and first failed request.
function pins(h,{inputs,context,prior,commands},strings) {
  const {event,atMs:now}=inputs.at(-1);
  const terms=[];
  function bind(term,x) {
    if (typeof x==="string") {
      if (!strings.includes(x)) strings.push(x);
      x=strings.indexOf(x);
    }
    requireThat(term && (typeof x==="boolean" || Number.isSafeInteger(x)),"Unbound trial value");
    terms.push("(= "+term+" "+(x<0?"(- "+-x+")":x)+")");
  }
  const vars={now,input:event.payload,start:context,saved:prior.value};
  for (const [key,term] of Object.entries(h.vars)) bind(term,observed(vars,key));
  for (const [i,s] of h.routes[0].sends.entries()) {
    const c=commands[i];
    for (const [key,term] of Object.entries(s.fields)) bind(term,observed({sent:c.payload},key));
    bind(s.timeout,c.timeoutMs);
    if (s.safeUntil!==undefined) bind(s.safeUntil,c.safeUntilMs);
  }
  return and(terms);
}

export function jointAdmission(p,plan,h,checks) {
  const m=p.machine, [r]=h.routes, group=r.sends;
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length && !m.local &&
    !m.keyedReplies?.size && !h.ambient.bind && !h.ambient.cancel && !r.localReplies.length &&
    plan.handlers.filter(t=>t.from===h.from && t.event===h.event).length===1 &&
    m.source.states[h.from]?.on[h.event]===h.line && plan.callers.includes(h.event) &&
    m.inputs.events.has(h.event) && !m.inputs.timers.has(h.event) &&
    h.domain && h.valid && h.routes.length===1 && r.when==="true","Incomplete direct caller");
  const {boundary}=eventBoundary(p);
  requireThat(boundary?.guarded &&
    group.length>=2 && group.length<=8 && new Set(group.map(s=>s.operation)).size===group.length &&
    group.every(s=>s.when && !Object.keys(s.slots).length &&
      same(Object.keys(s.shape).sort(),Object.keys(s.fields).sort()) &&
      p.layout.rules.some(g=>g.operation===s.operation && !g.reply && !g.from)),
    "Need distinct guarded requests");
  guardCoverage([p,p],checks);
  const context=cells("context",plan.context,h.vars);
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  const parts=group.map((s,i)=>linkedRequest(checks,s,context,strings,i,true));
  requireThat(context.size===Object.keys(plan.context).length && parts.every((part,i)=>
    new Set(part.linked).size===context.size+Object.keys(group[i].shape).length),
    "Expected every request and context field");
  // Ask only about the region where every listed send is active.
  // Another subset of requests on this same exit may still commit.
  const active=and([r.when,...group.map(s=>s.when)]);
  const base=and([h.domain,h.valid,active]);
  const typed=and([base,...parts.map(s=>s.typed)]);
  const accepted=parts.map(s=>s.condition);
  const lengths=parts.some(s=>s.joined) ? "(declare-fun jointLength (Int) Int)\n"+
    strings.map((s,i)=>"(assert (= (jointLength "+i+") "+s.length+"))\n").join("") : "";
  const text=plan.smt+"; "+h.from+" + "+h.event+" L"+h.line+"\n"+lengths+
    parts.map((s,i)=>"; "+group[i].operation+" L"+group[i].line+" · "+s.linked.join(", ")+"\n"+s.header).join("")+
    "; Active together? Typed together? Each guard separately? All together?\n"+
    ask(base)+ask(typed)+accepted.map(g=>ask(and([typed,g]))).join("")+ask(and([typed,...accepted]));
  const result=answers(text);
  requireThat(result.length===parts.length+3 && result.every(x=>x==="sat" || x==="unsat"),
    "Incomplete joint guard comparison");
  const sites=group.map(({operation,line},i)=>({operation,line,linked:parts[i].linked,alone:result[i+2]}));
  if (result[0]!=="sat" || result[1]!=="sat" || result.at(-1)!=="unsat")
    return {reason:result.at(-1)==="sat" ? "The projection permits joint admission. Reachability is unknown." :
      "No simultaneous typed requests established"};
  const claim={cells:[{index:0}],boundary,group,active};
  return {claim,confirm(refusal,out,number) {
    const {name,operation,line,reply}=refusal.rule;
    const failed=group.findIndex(s=>s.operation===operation);
    requireThat(!reply && failed>=0 && h.from===refusal.prior.tag && h.event===refusal.inputs.at(-1).event.kind &&
      p.layout.rules.some(g=>g.name===name && g.line===line && g.operation===operation && !g.reply && !g.from),
      "Unmatched blocking guard");
    const trial=and([typed,pins(h,refusal,[...strings]),...accepted.slice(0,failed),"(not "+accepted[failed]+")"]);
    const script=text+"; Does the direct SQLite refusal match these requests?\n"+ask(trial);
    const expected=[...result,"sat"];
    checkEarly(same(answers(script),expected),"SQLite requests differ from the projected refusal");
    const proof={digest:hash(script),expected};
    if (out) {
      proof.file="event-conflict-"+number+"-joint.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    return {sites,failed,proof,conditional:group.some(s=>s.when!=="true")};
  }};
}

// Observe the direct decision before any FIFO replay could reject a
// different request. A caller trial is never a reply or a queue update.
export function jointTrial({machine:m,checks},frame,input,group) {
  let next=frame.next;
  const step=m.step(frame.state,input.event,()=>next++,input.atMs,frame.context);
  const commands=step.outboxCmds;
  if (commands.length<group.length && group.some(s=>s.when!=="true")) return;
  checkEarly(!step.deferred && same(commands.map(c=>c.kind),group.map(s=>s.operation)),
    "Unexpected direct requests");
  try { m.protocol.decision(m.version,step,frame.context); }
  catch (e) {
    if (!(e instanceof ContractError)) throw e;
    return {rule:checks.failure(e),commands};
  }
  checkEarly(false,"The generated decision admitted jointly excluded requests");
}

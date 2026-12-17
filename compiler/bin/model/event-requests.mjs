// Several guards can each admit a request, yet be incompatible on one
// decision. Share the source inputs, never the guards' private variables.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {checkEarly} from "./early-input-run.mjs";
import {activation,partitionError} from "./event-activations.mjs";
import {linkedRequest} from "./event-admission.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {wordTable} from "./guard-words.mjs";
import {cells} from "./guard-terms.mjs";
import {and} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const ask=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const answers=text=>solve(text,{bytes:4<<20}).split("\n");

// Use trial values only in the final replay checks, never as premises
// of an admission or conflict proof. Keep the chosen send order.
export function requestPins(h,{inputs,context,prior,commands,queue},strings,group=[]) {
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
  const vars={now,input:event.payload,start:context,saved:prior.value,queue};
  for (const [key,term] of Object.entries(h.vars)) {
    // An absent option has no payload to bind. Its discriminator is
    // mandatory and remains pinned alongside the other input fields.
    const parent=key.match(/^([^#]+)\.#Some(?:\.|$)/)?.[1];
    const tag=parent+".#isSome";
    if (parent && h.vars[tag] && h.slots[tag]==="Bool" && observed(vars,tag)===false) continue;
    bind(term,observed(vars,key));
  }
  const decision=and(terms);
  for (const [i,s] of group.entries()) {
    const c=commands[i], local=s.kind==="local";
    if (local) requireThat(c.kind==="call" && s.operation===c.operation && s.timeout===undefined &&
      s.safeUntil===undefined,"Expected an assigned local subject");
    for (const [key,term] of Object.entries(s.fields))
      bind(term,observed({local,sent:local?c.subject:c.payload},key));
    if (!local) bind(s.timeout,c.timeoutMs);
    if (s.safeUntil!==undefined) bind(s.safeUntil,c.safeUntilMs);
  }
  return {decision,all:and(terms)};
}

export function jointAdmission(p,plan,h,checks,selection) {
  const m=p.machine,index=selection?.index??0,r=h.routes[index];
  const mask=selection?.mask??(2**r.sends.length-1);
  const {group,active,inactive}=activation(h,index,mask);
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length && !m.local &&
    !m.keyedReplies?.size && !h.ambient.bind && !h.ambient.cancel && !r.localReplies.length &&
    plan.handlers.filter(t=>t.from===h.from && t.event===h.event).length===1 &&
    m.source.states[h.from]?.on[h.event]===h.line && plan.callers.includes(h.event) &&
    m.inputs.events.has(h.event) && !m.inputs.timers.has(h.event) &&
    h.domain && h.valid && (selection || h.routes.length===1 && r.when==="true") &&
    same(h,plan.handlers.find(t=>t.from===h.from && t.event===h.event)),"Incomplete direct caller");
  const {boundary}=eventBoundary(p);
  requireThat(boundary?.guarded &&
    (selection || group.length>=2) && new Set(r.sends.map(s=>s.operation)).size===r.sends.length &&
    group.every(s=>s.when && !Object.keys(s.slots).length &&
      same(Object.keys(s.shape).sort(),Object.keys(s.fields).sort()) &&
      p.layout.rules.some(g=>g.operation===s.operation && !g.reply && !g.from)),
    "Need distinct guarded requests");
  guardCoverage([p,p],checks);
  const context=cells("context",plan.context,h.vars);
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  const parts=group.map((s,i)=>linkedRequest(checks,s,context,strings,i));
  requireThat(context.size===Object.keys(plan.context).length && parts.every((part,i)=>
    new Set(part.linked).size===context.size+Object.keys(group[i].shape).length),
    "Expected every request and context field");
  // Inactive guard variables and assertions must not restrict this region.
  const base=and([h.domain,h.valid,active]);
  const typed=and([base,...parts.map(s=>s.typed)]);
  const accepted=parts.map(s=>s.condition);
  const words=parts.some(s=>s.joined) ? wordTable(strings) : "";
  const header=plan.smt+"; "+h.from+" + "+h.event+" L"+h.line+"\n";
  const region=selection ? "; Exit "+(index+1)+" L"+r.line+" · inactive "+
    inactive.map(s=>s.operation+" L"+s.line).join(", ")+"\n; Missing or overlapping exit?\n"+
    ask(partitionError(h)) : "";
  const text=header+region+words+
    parts.map((s,i)=>"; "+group[i].operation+" L"+group[i].line+" · "+s.linked.join(", ")+"\n"+s.header).join("")+
    "; Active together? Typed together? Each guard separately? All together?\n"+
    ask(base)+ask(typed)+accepted.map(g=>ask(and([typed,g]))).join("")+ask(and([typed,...accepted]));
  const results=answers(text);
  if (selection) requireThat(results[0]==="unsat","Ambiguous caller exit");
  const result=selection ? results.slice(1) : results;
  requireThat(result.length===parts.length+3 && result.every(x=>x==="sat" || x==="unsat"),
    "Incomplete joint guard comparison");
  const sites=group.map(({operation,line},i)=>({operation,line,linked:parts[i].linked,alone:result[i+2]}));
  if (result[0]!=="sat" || result[1]!=="sat" || result.at(-1)!=="unsat")
    return {reason:result.at(-1)==="sat" ? "The projection permits joint admission. See eventMultiple for any verified passing histories." :
      "No simultaneous typed requests established for this exact set"};
  const claim={cells:[{index}],boundary,group,active};
  if (selection) claim.matches=(frame,input,step)=>{
    if (step.nextState.tag!==r.to || step.entered!==r.entered) return false;
    const {decision}=requestPins(h,{inputs:[input],context:frame.context,prior:frame.state},[...strings]);
    const domain=and([h.domain,h.valid,decision]);
    return same(answers(header+ask(domain)+ask(and([domain,"(not "+active+")"]))),["sat","unsat"]);
  };
  return {claim,confirm(refusal,out,number) {
    const {name,operation,line,reply}=refusal.rule;
    const failed=group.findIndex(s=>s.operation===operation);
    requireThat(!reply && failed>=0 && same(refusal.commands.map(c=>c.kind),group.map(s=>s.operation)) &&
      h.from===refusal.prior.tag && h.event===refusal.inputs.at(-1).event.kind &&
      p.layout.rules.some(g=>g.name===name && g.line===line && g.operation===operation && !g.reply && !g.from),
      "Unmatched blocking guard");
    const bound=requestPins(h,refusal,[...strings],group);
    const trial=and([typed,bound.all,...accepted.slice(0,failed),"(not "+accepted[failed]+")"]);
    const pin=selection ? "; Can the same deciding input choose another activation?\n"+
      ask(and([h.domain,h.valid,bound.decision,"(not "+active+")"])) : "";
    const script=text+pin+"; Does the direct SQLite refusal match these requests?\n"+ask(trial);
    const expected=[...results,...(selection?["unsat"]:[]),"sat"];
    checkEarly(same(answers(script),expected),"SQLite requests differ from the projected refusal");
    const proof={digest:hash(script),expected};
    if (out) {
      proof.file="event-conflict-"+number+"-joint.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    return {sites,failed,proof,conditional:r.sends.some(s=>s.when!=="true"),
      ...selection && {activation:{index,line:r.line,inactive}}};
  }};
}

// Observe the direct decision before any FIFO replay could reject a
// different request. A caller trial is never a reply or a queue update.
export function jointTrial(p,frame,input,group,matches) {
  return attempt(p,frame,input,group,matches,true);
}

export function tryRefusal(p,frame,input,group) {
  return attempt(p,frame,input,group,undefined,false);
}

function attempt({machine:m,checks},frame,input,group,matches,excluded) {
  let next=frame.next;
  const step=m.step(frame.state,input.event,()=>next++,input.atMs,frame.context);
  const commands=step.outboxCmds;
  const ordered=same(commands.map(c=>c.kind),group.map(s=>s.operation));
  if (matches && (!ordered || !matches(frame,input,step))) return;
  if (commands.length<group.length && group.some(s=>s.when!=="true")) return;
  checkEarly(!step.deferred && ordered,
    "Unexpected direct requests");
  try { m.protocol.decision(m.version,step,frame.context); }
  catch (e) {
    if (!(e instanceof ContractError)) throw e;
    return {rule:checks.failure(e),commands,decision:step};
  }
  if (excluded) checkEarly(false,"The generated decision admitted jointly excluded requests");
}

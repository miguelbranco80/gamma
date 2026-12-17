// The request already exists. Pin its actual wire payload, the saved
// state and the immutable context. Only the trial pins a reply or clock.
import {linkedRequest} from "./event-admission.mjs";
import {requestPins} from "./event-requests.mjs";
import {cells,guardTerms} from "./guard-terms.mjs";
import {wordTable} from "./guard-words.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {rename,solve} from "./source-prefix.mjs";

const no=x=>"(not "+x+")";
function exchange(h,cmd,checks,context,strings) {
  const check=checks.find(c=>c.reply && c.operation+"::"+c.reply===h.event);
  if (!check) return {header:"",condition:"true"};
  const q=check.query;
  requireThat(q && !q.queue && !q.joins.length,"Unsupported incoming exchange");
  const input=Object.fromEntries(Object.entries(h.shape).filter(([k])=>/^input(\.|$)/.test(k)));
  const fields=new Map([...context,...cells("reply.value",input,h.vars)]);
  for (const v of q.variables) if (v.field.startsWith("request.")) {
    let x=cmd.payload;
    for (const k of v.field.split(".").slice(1)) {
      requireThat(Object.hasOwn(x,k),"Incomplete stored request");
      x=x[k];
    }
    requireThat(typeof x===v.type && ["string","number","boolean"].includes(v.type),"Unsupported request field");
    if (typeof x==="string") {
      if (!strings.includes(x)) strings.push(x);
      x=strings.indexOf(x);
    }
    const type={number:"Int",boolean:"Bool",string:"String"}[v.type];
    fields.set(v.field,{type,term:typeof x==="number" && x<0?"(- "+(-x)+")":String(x)});
  }
  const local=t=>rename(t,"in").replace(/\b(oldTyped|oldAccepts|newAccepts)\b/g,"in_$1");
  const part=guardTerms(q,fields,strings,128,local);
  requireThat(part.linked.length===q.variables.length,"Unbound incoming exchange field");
  return part;
}

export function blockedProof(plan,h,p,checks,trial) {
  const {cmd,input,context,prior,decision,site,rule,fromMs}=trial;
  const {outboxCmds:commands}=decision;
  requireThat(!plan.gaps.length && !h.ambient.bind && !h.ambient.cancel &&
    h.domain && h.valid && h.vars.now && h.shape.now==="Instant" &&
    h.from===prior.tag && h.event===input.event.kind && p.machine.source.states[h.from]?.on[h.event]===h.line &&
    plan.handlers.filter(k=>k.from===h.from && k.event===h.event).length===1 &&
    h.routes.every(r=>r.when && !r.localReplies.length && r.sends.length<=4) &&
    cmd.kind===h.event.split("::")[0] && commands[site]?.kind===rule.operation &&
    p.layout.rules.some(r=>r.operation===rule.operation && r.name===rule.name && r.line===rule.line &&
      !r.reply && !r.from),"Incomplete reply handler or guard");
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),
    ...checks.flatMap(c=>c.query?.strings??[])])];
  const args=cells("context",plan.context,h.vars);
  const data={inputs:[input],context,prior,commands};
  const vars=Object.fromEntries(Object.entries(h.vars).filter(([k])=>/^(start|saved)(\.|$)/.test(k)));
  const fixed=requestPins({...h,vars},data,strings).decision;
  const observed=requestPins(h,data,strings).decision;
  const incoming=exchange(h,cmd,checks,args,strings);
  const base=and([h.domain,h.valid,fixed,incoming.condition,
    "(<= "+fromMs+" "+h.vars.now+" "+Number.MAX_SAFE_INTEGER+")"]);
  const headers=[],samples=[],passes=[];
  let joined=false;
  for (const r of h.routes) {
    const parts=r.sends.map(s=>{
      const part=linkedRequest(checks,s,args,strings,headers.length);
      requireThat(!Object.keys(s.slots).length && same(Object.keys(s.shape).sort(),Object.keys(s.fields).sort()) &&
        part.linked.length===Object.keys(s.shape).length+Object.keys(plan.context).length,
        "Incomplete outgoing request");
      headers.push(part.header);
      joined||=part.joined;
      return part;
    });
    // Never assume a sampled exit, selected requests or earlier acceptance.
    passes.push(and([r.when,...r.sends.map((s,i)=>"(=> "+s.when+" "+parts[i].condition+")")]));
    if (r.to!==decision.nextState.tag || r.entered!==decision.entered) continue;
    for (let mask=0;mask<2**r.sends.length;mask++) {
      const active=r.sends.flatMap((s,i)=>mask&(1<<i)?[i]:[]), group=active.map(i=>r.sends[i]);
      if (!same(group.map(s=>s.operation),commands.map(q=>q.kind))) continue;
      const pins=requestPins(h,data,strings,group);
      samples.push(and([r.when,pins.all,...r.sends.map((s,i)=>active.includes(i)?s.when:no(s.when)),
        ...active.map(i=>parts[i].typed),...active.slice(0,site).map(i=>parts[i].condition),parts[active[site]].denied]));
    }
  }
  const script=plan.smt+"; "+plan.digest+" · "+h.from+" + "+h.event+" L"+h.line+"\n"+
    "; "+JSON.stringify({cmd,prior,context,vars:h.vars,strings,rule,fromMs})+"\n"+
    (joined?wordTable(strings):"")+incoming.header+headers.join("")+
    "; Actual admitted reply and denied outbound request?\n"+query(and([base,observed,or(samples)]))+
    "; Some admitted input missing an exit? Some exit permitting every active request?\n"+
    query(and([base,no(or(h.routes.map(r=>r.when)))]))+query(and([base,or(passes)]));
  const expected=solve(script,{bytes:4<<20}).split("\n");
  if (same(expected,["sat","unsat","unsat"])) return {script,expected};
}

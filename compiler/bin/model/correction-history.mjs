// A number may be revised while a read is outstanding. Start each
// candidate history at the launch value and update it at the HANDLER.
// A deferred arrival is not a revision until its handling decision.
import {checkEffects} from "./decision-coverage.mjs";
import {and,numeric} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {typeAt} from "./reply-result.mjs";

export const bounds={numbers:4,choices:16,steps:96,sites:12,proofs:4,bytes:8<<20,
  checks:4096,questions:48,stores:40,paths:24,assignments:60};
const eq=(x,y)=>"(= "+x+" "+y+")";
const ite=(c,x,y)=>"(ite "+c+" "+x+" "+y+")";
const scalar=(shape,root,predicate=numeric)=>Object.entries(shape)
  .filter(([k,t])=>(k===root || k.startsWith(root+".")) && !k.includes("#") && predicate(t)).map(([k])=>k);
const text=t=>t==="String";
const number=(layout,shape,k)=>numeric(typeAt(layout,shape,wire(k).split(".").slice(1)));
const value="queuedValue",count="queuedTimes",latest="currentNumber";

function callerFields(plan,p,event) {
  if (plan.timers.some(t=>t.event===event) || !p.machine.inputs.events.has(event)) return [];
  const hs=plan.handlers.filter(h=>h.event===event);
  if (!hs.length) return [];
  const keys=[null];
  for (const id of scalar(hs[0].shape,"input",text))
    for (const start of scalar(plan.context,"start",text)) keys.push({id,start});
  return scalar(hs[0].shape,"input").filter(k=>number(p.layout,p.layout.events[event],k))
    .flatMap(input=>keys.map(key=>({event,input,key})));
}

export function numbers(plan,p,event) {
  const [operation,tag]=event.split("::"),t=p.layout.operations[operation]?.replies?.[tag];
  const hs=plan.handlers.filter(h=>h.event===event);
  if (!t || !hs.length || !p.machine.inputs.replies.has(event)) return [];
  const fields=scalar(hs[0].shape,"input").filter(k=>number(p.layout,t,k));
  requireThat(fields.length<=bounds.numbers && hs.every(h=>fields.every(k=>h.vars[k] && numeric(h.shape[k]))),
    "Incomplete reply numbers");
  return fields;
}

// All sites of the selected write must take their decision on the
// same kind of read reply. Include quiet paths and all other handlers
// in the induction, even where the reply itself makes no request.
export function corrections(plan,p) {
  checkEffects(plan);
  requireThat(!plan.gaps.length && plan.assignments.open===0 && plan.assignments.unlisted===0 &&
    plan.guards.checked===plan.guards.branches && plan.handlers.every(h=>h.domain && h.valid &&
      h.ambient && !h.ambient.bind && !h.ambient.cancel && !h.openGuard) &&
    plan.handlers.reduce((n,h)=>n+h.routes.length,0)<=bounds.steps &&
    plan.digest===p.info.digest && !p.machine.local && !p.machine.keyedReplies?.size,
    "Need complete checked correction decisions");
  const initial=scalar(plan.context,"start").filter(k=>number(p.layout,["record",p.layout.args],k));
  if (!initial.length || initial.length>bounds.numbers) return [];
  const options=[];
  const writes=plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends
    .filter(s=>s.kind==="write").map(s=>({h,r,s}))));
  for (const [operation,sites] of Map.groupBy(writes,x=>x.s.operation)) {
    const {h,s}=sites[0],reply=h.event,read=reply?.split("::")[0];
    if (p.layout.operations[read]?.mode!=="read" || p.layout.operations[operation]?.mode!=="write" ||
        sites.length>bounds.sites || !sites.every(x=>x.h.event===reply && x.s.when) ||
        new Set(sites.map(x=>x.r)).size!==sites.length) continue;
    const offered=numbers(plan,p,reply);
    if (!offered.length) continue;
    const inputs=plan.callers.flatMap(event=>callerFields(plan,p,event));
    const choices=inputs.flatMap(q=>initial.map(start=>({...q,start})));
    if (!choices.length || choices.length>bounds.choices) continue;
    const fields=scalar(s.shape,"sent").filter(k=>number(p.layout,p.layout.operations[operation].payload,k));
    for (const sent of fields) if (sites.every(x=>x.s.fields[sent] && numeric(x.s.shape[sent])))
      options.push({operation,sent,reply,offered,choices,lines:sites.map(x=>x.s.line)});
  }
  return options;
}

export function track(plan,{operation,sent},{start,event,input,key}) {
  checkEffects(plan);
  const states=new Map(),steps=[];
  const header=plan.smt+"\n; "+latest+" starts at "+start+", updated by "+event+" "+input+" "+JSON.stringify(key)+
    "\n; "+value+" remembers "+operation+" "+sent+"\n"+
    [latest,value,count].map(k=>"(declare-const "+k+" Int)\n").join("");
  for (const {tag,shape} of plan.states) {
    const facts=[0,1].map(b=>({a:count,op:"==",b}));
    const slots=[latest,value,start,...scalar(shape,"saved")];
    requireThat(slots.length<=16,"Large correction state");
    for (const [i,a] of slots.entries()) for (const b of slots.slice(i+1)) {
      facts.push({a,op:"==",b});
      // A revision need not be copied. An ignored decrease, for
      // instance, can leave a saved quantity above the last input.
      if (a===latest && b.startsWith("saved")) facts.push({a,op:"<=",b},{a,op:">=",b});
    }
    states.set(tag,{tag,excluded:true,facts});
  }
  for (const h of plan.handlers) for (const r of h.routes) {
    const first=h.from===null;
    requireThat(h.vars[start] && (h.event!==event || h.vars[input] &&
      (!key || h.vars[key.id] && h.vars[key.start])),"Missing correction field");
    const pre={...h.vars,[count]:first?"0":count,[latest]:first?h.vars[start]:latest,[value]:value};
    const post={...r.updates,[start]:h.vars[start],[count]:pre[count],[latest]:pre[latest],[value]:value};
    if (h.event===event) post[latest]=key?ite(eq(h.vars[key.id],h.vars[key.start]),h.vars[input],latest):h.vars[input];
    const sends=r.sends.filter(s=>s.operation===operation);
    requireThat(sends.length<=1,"More than one related write in a route");
    const s=sends[0];
    if (s) {
      requireThat(s.kind==="write" && s.when && s.fields[sent] && numeric(s.shape[sent]),"Missing write number");
      post[count]=ite(s.when,"(+ "+pre[count]+" 1)",pre[count]);
      post[value]=ite(s.when,s.fields[sent],value);
    }
    steps.push({h,r,pre,post,send:s,guard:and([h.domain,h.valid,r.when]),id:"revisionStep"+steps.length});
  }
  return {states,steps,header,operations:[],rules:[]};
}

export const history={latest,value,count};

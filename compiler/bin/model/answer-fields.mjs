// Pick one remote request, remember its scalar arguments while it
// remains live, and compare them with the answer that takes a transition.
// Neither an operation name nor a common field name implies identity.
import { and, numeric } from "./induction-logic.mjs";
import { inductRelations } from "./induction.mjs";
import { requireThat, same, wireKey } from "./load.mjs";

const entries = Object.entries;
const scalar = shape => entries(shape).filter(([k])=>!k.includes("#"));
const wire = k => k.split(".").slice(1).map(wireKey).join(".");
const first = k => "request."+k;
const input = shape => scalar(shape).filter(([k])=>k==="input" || k.startsWith("input."));
const regular = name => name?.includes("::") && !/::(TimedOut|UncertainCrash|Expired)$/.test(name);
const compatible = (t,v)=>t===v || (numeric(t) && numeric(v));
const pairs = (a,b) => a.flatMap(([x,t])=>b.filter(([,v])=>compatible(t,v))
  .flatMap(([y])=>["==","!="].map(op=>({a:first(x),op,b:y}))));

// These labels select trials and the short text, never premises of a
// proof. Keep all the compatible scalar pairs in the machine report.
function focus(x,y,request,answer) {
  if (wire(x)===wire(y)) return "path";
  const end = k=>wire(k).split(".").at(-1);
  const unique = (keys,k)=>keys.filter(([a])=>end(a)===end(k)).length===1;
  if (end(x)===end(y) && unique(request,x) && unique(answer,y)) return "name";
  const type = request.find(([k])=>k===x)[1];
  const only = keys=>keys.filter(([,t])=>compatible(t,type)).length===1;
  if (only(request) && only(answer)) return "type";
}

// A real request is queued into this state. A stay can retain the
// command through unrelated inputs and other replies. Entry retires it.
// Allow *every* stay, even one that would have settled it. This loses
// precision but cannot exclude a real path to the selected reply.
function group(plan,model,moves,operation,sites,id) {
  const request = scalar(sites[0].s.shape);
  if (!request.length) return [];
  requireThat(sites.every(x=>same(x.s.shape,sites[0].s.shape)),"Inconsistent request schema");
  const live = new Set(sites.map(x=>x.r.to));
  const incoming = moves.filter(({h})=>live.has(h.from) && regular(h.event) &&
    h.event.split("::")[0]===operation && input(h.shape).some(([,t])=>request.some(([,v])=>compatible(t,v))));
  if (!incoming.length) return [];
  const label = tag=>operation+"/live/"+tag;
  const terms = request.map(([k,t],i)=>{
    const v = "req"+id+"_"+i;
    model.header += "; "+operation+"."+wire(k)+"\n(declare-const "+v+" "+(t==="Bool" ? "Bool" : "Int")+")\n";
    return [first(k),v];
  });
  const marked = Object.fromEntries(terms);
  const add = (from,to,h,r,post,send) => {
    const pre = from===null ? h.vars : {...h.vars,...marked};
    model.steps.push({id:"reqStep"+model.steps.length,h:{from,event:h.event,vars:pre},
      r:{to,line:send?.line??r.line},pre,post,guard:and([h.domain,r.when,send?.when??"true"])});
  };
  for (const tag of live) {
    const st = plan.states.find(s=>s.tag===tag);
    requireThat(st,"Unknown request destination");
    const fields = scalar({...st.shape,...plan.context});
    model.states.set(label(tag),{tag:label(tag),excluded:true,facts:pairs(request,fields)});
  }
  const persist = (h,r,fields) => ({...Object.fromEntries(Object.keys(plan.context).map(k=>[k,h.vars[k]])),
    ...r.updates,...fields});
  for (const {h,r,s} of sites) {
    const original = Object.fromEntries(request.map(([k])=>[first(k),s.fields[k]]));
    add(null,label(r.to),h,r,persist(h,r,original),s);
  }
  for (const {h,r} of moves) if (live.has(h.from) && !r.entered) {
    requireThat(h.from===r.to,"A stay changed state");
    add(label(h.from),label(h.from),h,r,persist(h,r,marked));
  }
  const rows = [];
  for (const [tag,group] of Map.groupBy(incoming,({h,r})=>[operation,h.from,h.event,r.to].join("/"))) {
    const {h:entry,r:exit} = group[0], answer = input(entry.shape);
    const st = {tag,excluded:true,facts:pairs(request,answer)};
    model.states.set(tag,st);
    for (const {h,r} of group) {
      requireThat(same(answer,input(h.shape)),"Inconsistent reply fields");
      add(label(h.from),tag,h,r,{...h.vars,...marked});
    }
    const row = {operation,event:entry.event,state:entry.from,to:exit.to,
      requestLines:[...new Set(sites.filter(x=>x.r.to===entry.from).map(x=>x.s.line))],
      lines:[...new Set(group.map(x=>x.r.line))]};
    rows.push({ row,group,finish() {
      row.fields = [];
      for (const [x,t] of request) for (const [y,v] of answer) if (compatible(t,v)) {
        const selection = focus(x,y,request,answer);
        const rule = st.facts.find(f=>f.a===first(x) && f.b===y);
        row.fields.push({request:wire(x),answer:wire(y),type:t,...(t!==v && {answerType:v}),selection,
          comparison:rule ? (rule.op==="==" ? "equal" : "different") : "open"});
      }
      if (st.excluded) row.excluded = true;
      return row;
    }});
  }
  return rows;
}

export function compareAnswers(plan,out) {
  const moves = plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const sends = moves.flatMap(({h,r})=>r.sends.filter(s=>["write","read"].includes(s.kind)).map(s=>({h,r,s})));
  requireThat(moves.length<=1024 && sends.length<=384,"Too many request or handler sites");
  const model = {header:plan.smt,states:new Map(),steps:[],rules:[],operations:[]};
  const questions = [];
  for (const [op,sites] of Map.groupBy(sends,x=>x.s.operation))
    questions.push(...group(plan,model,moves,op,sites,questions.length));
  if (!questions.length) return;
  const cert = inductRelations(model,out,"answer-fields.smt2");
  const result = {status:"conditional",digest:plan.digest,...cert,rows:questions.map(q=>q.finish()),
    scope:"For a request issued in a fresh instance, if its own named reply commits the indicated transition, compare the listed scalar fields.",
    limits:"Assumes attempt retirement on entry, no upgrade and no deferred remote reply. Only projected scalar fields. Executable guards can restrict paths further. A shared name selects a trial and supplies no policy."};
  return {questions,result};
}

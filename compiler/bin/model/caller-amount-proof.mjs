// A saved amount can be the first matching submission or the latest
// correction. Freeze both histories for every candidate filter. Only an
// exclusion on ALL write sites earns a claim about the queued number.
import {checkEffects} from "./decision-coverage.mjs";
import {inductRelations,relationCertificate} from "./induction.mjs";
import {and,invariant,numeric,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {limit} from "./receipt-origin-model.mjs";
import {query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const eq=(x,y)=>"(= "+x+" "+y+")";
const ite=(c,x,y)=>"(ite "+c+" "+x+" "+y+")";
const mark=i=>"pairSeen"+i;
const memory=(i,j)=>"pairValue"+i+"_"+j;
const test=(h,key)=>key?eq(h.vars[key.input],h.vars[key.start]):"true";
const scalar=k=>!k.includes("#");

function choices(plan,event) {
  const handlers=plan.handlers.filter(h=>h.event===event);
  const fields=Object.entries(handlers[0].shape).filter(([k,t])=>
    k.startsWith("input.") && scalar(k) && (numeric(t) || t==="String"));
  if (fields.length>8 || !fields.some(([,t])=>numeric(t))) return;
  const keys=[null];
  for (const [input,t] of fields) if (t==="String")
    for (const [start,v] of Object.entries(plan.context)) if (scalar(start) && v===t) keys.push({input,start});
  if (keys.length>8) return;
  requireThat(handlers.every(h=>fields.every(([k,t])=>h.vars[k] && h.shape[k]===t) &&
    keys.every(key=>!key || h.vars[key.start] && h.shape[key.start]==="String")),
    "Missing fields in a caller history");
  return {fields,tries:keys.flatMap(key=>["first","previous"].map(which=>({which,key})))};
}

function track(plan,event,{fields,tries}) {
  const states=new Map(),steps=[];
  let header=plan.smt+"\n";
  for (const [i,q] of tries.entries()) {
    header+="; "+mark(i)+" at "+event+" "+JSON.stringify(q)+"\n(declare-const "+mark(i)+" Bool)\n";
    for (const [j,[field]] of fields.entries()) header+="; "+field+"\n(declare-const "+memory(i,j)+" Int)\n";
  }
  for (const {tag,shape} of plan.states) {
    const facts=tries.flatMap((_,i)=>[true,false].map(b=>({a:mark(i),op:"==",b})));
    for (const [b,t] of Object.entries(shape)) if (scalar(b))
      for (const [j,[,type]] of fields.entries()) if (type===t)
        for (const i of tries.keys()) facts.push({a:memory(i,j),op:"==",b});
    states.set(tag,{tag,excluded:true,facts});
  }
  for (const h of plan.handlers) for (const r of h.routes) {
    const pre={...h.vars},post={...r.updates};
    for (const [i,{key,which}] of tries.entries()) {
      const seen=mark(i),match=h.event===event?test(h,key):"false";
      pre[seen]=h.from===null?"false":seen;
      post[seen]=or([pre[seen],match]);
      const accept=which==="first"?and(["(not "+pre[seen]+")",match]):match;
      for (const [j,[field]] of fields.entries()) {
        const value=memory(i,j);
        pre[value]=value;
        post[value]=h.event===event?ite(accept,h.vars[field],value):value;
      }
    }
    const guard=and([h.domain,h.valid,r.when]);
    steps.push({h,r,pre,post,guard,id:"pairStep"+steps.length});
  }
  return {header,states,steps,operations:[],rules:[]};
}

function classify(rows,expected) {
  requireThat(same(expected.slice(0,3),["sat","unsat","sat"]) &&
    expected.every(x=>x==="sat" || x==="unsat"),"Unconfirmed pair history");
  let n=3;
  const excluded=()=>expected[n++]==="unsat";
  const result=rows.map(({input,key,which,textFields})=>{
    const paired=excluded(),min=excluded(),max=excluded();
    const different=textFields.filter(excluded);
    return {input,key,which,textFields,paired,min:paired && min,max:paired && max,different:paired?different:[]};
  });
  requireThat(n===expected.length,"Wrong number of pair checks");
  return result;
}

export function checkedPair(q) {
  return same(q.rows,classify(q.rows,q.proof.expected));
}

export function callerPair(plan,operation,sent) {
  checkEffects(plan);
  requireThat(!plan.gaps.length && plan.assignments.open===0 && plan.assignments.unlisted===0 &&
    plan.guards.checked===plan.guards.branches && plan.handlers.every(h=>
      h.domain && h.valid && h.ambient && !h.ambient.bind && !h.ambient.cancel && !h.openGuard),
    "Need complete checked caller decisions");
  const calls=plan.handlers.filter(h=>h.routes.some(r=>r.sends.some(s=>s.operation===operation)));
  const event=calls[0]?.event;
  if (!plan.callers.includes(event) || plan.timers.some(t=>t.event===event) || !calls.every(h=>h.event===event)) return;
  const options=choices(plan,event);
  if (!options) return;
  const {fields,tries}=options;
  const m=track(plan,event,options),{header,states}=m;
  const {proof,stats}=inductRelations(m);
  const certificate=relationCertificate(m);
  requireThat(certificate.startsWith(header) && hash(certificate)===proof.digest,"Different pair induction");
  let script=header+"(push 1)\n"+certificate.slice(header.length)+"(pop 1)\n";
  const sites=[];
  for (const {id,h,r,guard,pre} of m.steps) for (const s of r.sends) if (s.operation===operation) {
    requireThat(s.kind==="write" && s.when && s.fields[sent] && numeric(s.shape[sent]),"Unknown caller write");
    const name=id+"At"+sites.length;
    script+="; "+h.from+" on "+event+" at L"+s.line+"\n"+
      "(define-fun "+name+" () Bool "+and([guard,invariant(states.get(h.from),pre),s.when])+")\n";
    sites.push({h,name,value:s.fields[sent],line:s.line});
  }
  const some=f=>query(or(sites.map(s=>and([s.name,f(s)]))));
  script+=some(()=>"true");
  const hypotheses=[];
  for (const [i,{which,key}] of tries.entries()) for (const [j,[input,t]] of fields.entries()) if (numeric(t)) {
    script+="; "+input+" · "+which+" · "+JSON.stringify(key)+" · no pair, differs from minimum, differs from maximum\n";
    script+=some(({h})=>"(not "+and([mark(i),test(h,key)])+")");
    for (const op of ["<=",">="]) script+=some(({h,value})=>{
      const a=memory(i,j),b=h.vars[input];
      return wrong(value,ite("("+op+" "+a+" "+b+")",a,b));
    });
    const textFields=[];
    for (const [k,[textField,v]] of fields.entries()) if (v==="String" && textField!==key?.input) {
      textFields.push(textField);
      script+="; Same "+textField+"?\n"+some(({h})=>eq(memory(i,k),h.vars[textField]));
    }
    hypotheses.push({input,key,which,textFields});
    requireThat(script.length<=limit.bytes,"Oversized caller comparison");
  }
  const expected=solve(script,limit).split("\n");
  return {event,operation,sent,sites:sites.map(s=>s.line),rows:classify(hypotheses,expected),stats,script,
    proof:{expected,solver:proof.solver,digest:hash(script)}};
}

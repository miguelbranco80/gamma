// Find a pair of receipts with a common starting outcome. For each
// changed scalar, ask whether just one of the two routes can leave it.
// The search is bounded. Only the four real histories count as evidence.
import {and,holds,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {copy,input,link,start} from "./order-formula.mjs";
import {query} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {substitute} from "./source-inputs.mjs";
import {rename,solve} from "./source-prefix.mjs";

const eq=(x,y)=>"(= "+x+" "+y+")";
const kind=t=>t==="Bool"?"boolean":t==="String"?"string":"number";
const slots=s=>Object.keys(s.vars).filter(input).sort();

function pins(side,frame,strings) {
  const terms=[side.domain,eq(side.vars.now,frame.now)];
  for (const [key,id] of Object.entries(side.vars)) if (key!=="now" && !input(key)) {
    let v=observed({start:frame.context,saved:frame.state.value},key);
    if (typeof v==="string") {
      if (!strings.includes(v)) strings.push(v);
      v=strings.indexOf(v);
    }
    if (typeof v!=="boolean" && !Number.isSafeInteger(v)) return;
    terms.push(eq(id,v<0?"(- "+(-v)+")":v));
  }
  return and(terms);
}

// An arbitrary one-field difference often changes an unrelated refusal
// while both arms already lack something else. Require this edit to
// break a proved entry condition on the arm that changes its mind.
export function conditionFields(f) {
  const fields=[f.a,f.b,f.c,f.plus].filter(k=>typeof k==="string");
  return fields.every(k=>(start(k) || input(k)) && !k.includes("#"))?fields.filter(input):[];
}

export function* receiptEdits(plan,rules,handlers,frames,terminals,stats,gaps,bounds) {
  const sides=[0,1,2,3].map(i=>copy(handlers[i%2],i));
  const [a,b,c,d]=sides,strings=[...plan.strings];
  const fields=slots(a);
  if (!fields.length || fields.length>bounds.fields || fields.some(k=>k.includes("#")) ||
      sides.some(s=>!same(slots(s),fields) || fields.some(k=>!s.h.shape[k] || s.h.shape[k]!==a.h.shape[k]))) {
    gaps.add("Need the same set of scalar receipt fields");
    return;
  }
  const terms=sides.map((s,i)=>pins(s,frames[i%2],strings));
  if (terms.includes(undefined)) {gaps.add("Incomplete frame");return;}
  // 0 and 1 receive the original payload. 2 and 3 get the same edit.
  terms.push(link(a.vars,b.vars,input),link(c.vars,d.vars,input));
  const sameExit=(s,t)=>or(s.routes.filter(r=>r.entered && r.to===t).map(r=>r.when));
  const otherExit=(s,t)=>or(s.routes.filter(r=>r.entered && r.to!==t && terminals.has(r.to)).map(r=>r.when));
  const shared=[...new Set(a.routes.filter(r=>r.entered && terminals.has(r.to) &&
    b.routes.some(o=>o.entered && o.to===r.to)).map(r=>r.to))];
  const options=[];
  for (const target of shared) for (const i of [0,1]) {
    if (!sides[i].routes.some(r=>r.entered && r.to!==target && terminals.has(r.to))) continue;
    const switchOne=and([sameExit(a,target),sameExit(b,target),
      otherExit(sides[i+2],target),sameExit(sides[3-i],target)]);
    const h=handlers[i];
    const facts=rules.filter(r=>r.from===h.from && r.event===h.event && r.target===target &&
      r.kind==="entry" && r.terminal && !r.excluded).flatMap(r=>r.facts);
    for (const key of fields) {
      const breaks=facts.filter(f=>conditionFields(f).includes(key)).map(f=>
        and([holds(sides[i].vars,f),"(not "+holds(sides[i+2].vars,f)+")"]));
      if (!breaks.length) continue;
      if (options.length+stats.queries>=bounds.questions) {gaps.add("question limit");break;}
      const keep=link(a.vars,c.vars,k=>input(k) && k!==key);
      const change="(distinct "+a.vars[key]+" "+c.vars[key]+")";
      options.push({target,i,key,goal:and([switchOne,keep,change,or(breaks)])});
    }
  }
  if (!options.length) return;
  const script=sides.map(s=>rename(plan.smt,s.index)).join("\n")+"\n(assert "+and(terms)+")\n";
  const answers=solve(script+options.map(x=>query(x.goal)).join(""),bounds).split("\n");
  stats.queries+=options.length;
  requireThat(answers.length===options.length && answers.every(x=>x==="sat" || x==="unsat"),
    "Incomplete receipt comparisons");
  const initial=fields.map(field=>({id:a.vars[field],type:kind(a.h.shape[field]),field}));
  for (const [index,{target,i,key,goal}] of options.entries()) if (answers[index]==="sat") {
    const variables=[...initial,{id:c.vars[key],type:kind(a.h.shape[key]),field:"edit"}];
    const result=solve(script+"(assert "+goal+")\n(check-sat)\n(get-value ("+
      variables.map(v=>v.id).join(" ")+"))\n",bounds);
    requireThat(result.startsWith("sat\n"),"Unreproducible receipt proposal");
    const {edit,...rest}=model({variables,strings},result.slice(4));
    const original=substitute(undefined,rest,["input"]);
    const edited=substitute(original,{[key]:edit},["input"]);
    yield {target,i,key,original,edited};
  }
}

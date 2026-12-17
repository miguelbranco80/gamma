// A reply enters one timed state. Each queued caller either stays there
// or enters it again. Neither kind queues work or defers an input. The
// scheduler consumes one item on every step. A marked position tracks
// visits and the alarm that survives, including position zero (the reply).
import {formulaReader} from "./decision-formula.mjs";
import {expressionTerm} from "./decision-rule.mjs";
import {and,or,numeric} from "./induction-logic.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {remoteBoundary} from "./remote-fifo.mjs";
import {payload,query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const no=x=>"(not "+x+")";
const eq=(x,y)=>"(= "+x+" "+y+")";
const saved=k=>/^saved(?:\.|$)/.test(k);
const input=k=>/^input(?:\.|$)/.test(k);
const sorted=keys=>[...keys].sort();
const active=h=>and([h.domain,h.valid]);

function inventory(layout,type,shape,role) {
  const wire=new Map([...payload(layout,type)].map(([path,t])=>[role+path,t]));
  const keys=Object.keys(shape).filter(role==="saved"?saved:input);
  requireThat(keys.length && keys.length<=4 && keys.length===wire.size && keys.every(k=>
    numeric(shape[k]) && shape[k]===wire.get(k.split(".").map(wireKey).join("."))),
    "Need all numeric FIFO fields on "+role);
  return sorted(keys);
}

// Leave all existing first-entry and stay-only cases to their own proof.
export function foldPlan(plan,p,h,claim,bounds) {
  const [c]=claim.cells, {possible}=claim.fifo;
  if (claim.cells.length!==1 || !c.entered || !c.arm || c.terminal || c.queue || c.requests ||
      !possible.some(event=>plan.handlers.some(k=>k.from===c.to && k.event===event &&
        k.routes.length===1 && k.routes[0].to===c.to && k.routes[0].entered))) return;
  const {machine:m,layout}=p, state=plan.states.find(s=>s.tag===c.to);
  requireThat(!plan.gaps.length && !m.local && !m.keyedReplies?.size && !claim.boundary.emits &&
    !claim.fresh && !c.condition && !Object.keys(state.slots).length &&
    same(remoteBoundary(plan,p,h),claim.fifo) && same(plan.entryTimers.find(t=>t.state===c.to),
      {state:c.to,...c.arm}),"Unsupported repeated FIFO boundary");
  const fields=inventory(layout,layout.states[m.version][c.to],state.shape,"saved");
  const callers=possible.map(event=>plan.handlers.find(k=>k.from===c.to && k.event===event));
  const [op,tag]=h.event.split("::");
  const rows=[h,...callers].map((k,i)=>{
    const r=k?.routes[0];
    requireThat(k && k.routes.length===1 && r.to===c.to && r.when==="true" && k.valid && k.domain &&
      !k.ambient.cancel && !k.ambient.bind && !k.ambient.clock && !Object.keys(k.slots).length &&
      !r.sends.length && !r.localReplies.length && same(sorted(Object.keys(r.updates)),fields) &&
      (!i || k.line===m.source.states[c.to].on[k.event] && fields.every(f=>k.shape[f]===state.shape[f])),
      "Expected unconditional numeric FIFO updates without new work");
    inventory(layout,i?layout.events[k.event]:layout.operations[op].replies[tag],k.shape,"input");
    const {event,shape,vars,domain,valid,sites}=k;
    return {event,shape,vars,domain,valid,sites,updates:r.updates,entered:r.entered,line:r.line};
  });
  const rules=rows.map(k=>{
    const read=formulaReader(plan,k);
    return {event:k.event,entered:k.entered,values:fields.map(f=>read.term(k.updates[f]))};
  });
  const fixed=fields.filter((f,i)=>rules.slice(1).every(r=>same(r.values[i],["field",f,"number"])));
  const source={smt:plan.smt,rows};
  const facts=discover(fields,fixed,source,bounds);
  const fold={fields,fixed,facts,rules,source};
  const routes=rows.slice(1).map(({event:caller,line,entered})=>({caller,line,entered,to:c.to,terminal:false,
    requests:[],...entered && {arm:c.arm}}));
  return {graph:[{scan:true,fold:true,routes}],fold};
}

const holds=(values,{field,limit})=>limit?
  "(<= "+values[field]+" "+values[limit]+")":"(>= "+values[field]+" 0)";

// Candidate discovery only. Prove every retained relation again together
// with the actual assignments, independent reference equations and clock.
function discover(fields,fixed,{smt,rows},bounds) {
  const candidates=fields.filter(f=>!fixed.includes(f)).flatMap(field=>
    [{field},...fixed.map(limit=>({field,limit}))]);
  if (!candidates.length) return [];
  const probes=candidates.map(f=>query(or(rows.map((k,i)=>and([active(k),
    i?holds(k.vars,f):"true",no(holds(k.updates,f))])))));
  const results=solve(smt+probes.join(""),bounds).split("\n");
  return candidates.filter((_,i)=>results[i]==="unsat");
}

// An independent transcription of each displayed equation. A reference
// field belongs to the prefix already consumed, never the new snapshot.
function equations(h,rule,fields) {
  const errors=[], names=new Map();
  for (const [i,f] of fields.entries()) names.set(h.vars[f],"ref"+i);
  const replace=term=>term.replace(/\bx\d+\b/g,x=>names.get(x)??x);
  const values=rule.values.map(expr=>{
    const [type,term]=expressionTerm(h,expr,[],errors);
    requireThat(type==="number","Non-numeric FIFO equation");
    return replace(term);
  });
  const safety=h.sites.map(s=>"(=> "+s.when+" "+s.safe+")");
  return {values,errors:[...errors.map(replace),...safety.map(no)]};
}

export function foldProof(digest,claim,graph,fold) {
  const {fields,fixed,facts,rules,source:{smt,rows}}=fold;
  const [start,...callers]=rows, [c]=claim.cells, [g]=graph;
  requireThat(graph.length===1 && g.fold && g.scan && rows.length===rules.length &&
    same(rows.map(r=>r.event),[claim.event,...claim.fifo.possible]) &&
    same(rows.map(r=>r.event),rules.map(r=>r.event)) && start.entered && rules[0].entered &&
    same(g.routes,callers.map(({event:caller,line,entered})=>({caller,line,entered,to:c.to,
      terminal:false,requests:[],...entered && {arm:c.arm}}))),"Different repeated entry inventory");
  const expected=[], ref=fields.map((_,i)=>"ref"+i), end=fields.map((_,i)=>"end"+i);
  const delay=c.arm.delayMs, due="(+ "+start.vars.now+" "+delay+")";
  const mark="(> mark 0)", position="(+ taken 1)";
  const prefix=(taken,visits,last,alive,deadline,actual,reference)=>and([
    "(<= 0 "+taken+" n)", "(<= 0 "+last+" "+taken+")",
    ...rules.every(r=>r.entered)?[eq(last,taken)]:[],
    eq(visits,"(ite (and "+mark+" (<= mark "+taken+")) 1 0)"),
    eq(alive,eq("mark",last)),eq(deadline,due),
    ...fields.map((f,i)=>eq(actual[f],reference[i])),
    ...fixed.map(f=>eq(actual[f],start.updates[f])),...facts.map(f=>holds(actual,f))
  ]);
  const prior=vars=>prefix("taken","visits","last","alive","deadline",vars,ref);
  let script="; Repeated FIFO entry · "+digest+" · "+hash(JSON.stringify([claim,graph,fold]))+"\n"+smt+
    ["n","mark","taken","visits","last","deadline",...ref,...end].map(x=>"(declare-const "+x+" Int)\n").join("")+
    "(declare-const alive Bool)\n(assert (and (>= n 0) (>= mark 0) "+active(start)+
    " (<= (- 9007199254740991) "+due+" 9007199254740991)))\n";
  for (const [i,k] of rows.entries()) {
    const rule=rules[i], {values,errors}=equations(k,rule,fields);
    const before=i?and([prior(k.vars),"(< taken n)",active(k),eq(k.vars.now,start.vars.now)]):"true";
    const after=i?prefix(position,"(+ visits (ite (= mark "+position+") 1 0))",
      rule.entered?position:"last",k.entered?eq("mark",position):"alive",
      k.entered?"(+ "+k.vars.now+" "+delay+")":"deadline",k.updates,values):
      prefix("0","0","0","(= mark 0)",due,k.updates,values);
    script+="; "+k.event+" L"+k.line+"\n"+query(before)+query(and([before,or([...errors,no(after)])]));
    expected.push("sat","unsat");
  }
  const final=Object.fromEntries(fields.map((f,i)=>[f,end[i]]));
  const result=and([eq("visits","(ite (> mark 0) 1 0)"),eq("alive","(= mark last)"),eq("deadline",due),
    ...fields.map((f,i)=>eq(final[f],ref[i])),...fixed.map(f=>eq(final[f],start.updates[f])),
    ...facts.map(f=>holds(final,f))]);
  script+="; Wrong final values, alarm or visit count?\n"+
    query(and([prior(final),"(= taken n)","(<= mark n)",no(result)]));
  expected.push("unsat");
  return {script,expected};
}

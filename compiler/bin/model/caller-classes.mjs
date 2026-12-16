// Explain an observed closed wait with a broader condition on one field.
// Proposals are disposable. Only a fresh proof under the weaker condition
// can justify reporting one, and only for instances already idle here.
import { and, numeric, or } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash, requireThat } from "./load.mjs";
import { substitute } from "./source-inputs.mjs";

const read = ({context,state},key) => observed({start:context,saved:state.value},key);
const divisible = n => n==="multipleOf" || n==="notMultipleOf";
const distinct = xs => [...new Set(xs)];

function accepts({op,value},x) {
  if (typeof x!==typeof value) return false;
  if (typeof x==="number" && !Number.isSafeInteger(x)) return false;
  if (op==="!=") return x!==value;
  if (op==="<") return x<value;
  if (op===">") return x>value;
  if (op==="<=") return x<=value;
  if (op===">=") return x>=value;
  return (BigInt(x)%BigInt(value)===0n)===(op==="multipleOf");
}

export const classIncludes = (condition,before) => accepts(condition,read(before,condition.key));

function literal(plan,value) {
  if (typeof value==="string") {
    const i = plan.strings.indexOf(value);
    return String(i<0 ? plan.strings.length : i);
  }
  return value<0 ? "(- "+(-value)+")" : String(value);
}

function conditionTerm(plan,x,{op,value}) {
  if (!x) return "false"; // unknown post-state
  if (divisible(op)) return "("+(op==="multipleOf" ? "=" : "distinct")+" (mod "+x+" "+value+") 0)";
  return "("+(op==="!=" ? "distinct" : op)+" "+x+" "+literal(plan,value)+")";
}

function* proposals(plan,shape,{closed,exit}) {
  for (const key of distinct(closed.facts.map(f=>f.key))) {
    if (key.includes("#")) continue;
    const here = read(closed.sample.before,key);
    if (shape[key]==="String") {
      for (const value of plan.strings.slice(0,12)) if (value!==here) yield {key,op:"!=",value};
      continue;
    }
    if (!numeric(shape[key]) || !Number.isSafeInteger(here)) continue;
    const points = distinct([exit && read(exit.before,key),...plan.constants].filter(Number.isSafeInteger)).slice(0,12);
    for (const value of points) if (value!==here) yield {key,op:"!=",value};
    // Equal shares may be written as e.part == total - e.part.
    const factors = distinct([2,3,...points.filter(n=>n>3 && n<=64)]).sort((a,b)=>a-b);
    // For example, every odd total also fails a four-way split.
    // Prefer all nonmultiples of four if the larger class holds.
    for (const value of factors.toReversed()) if (BigInt(here)%BigInt(value)!==0n)
      yield {key,op:"notMultipleOf",value};
    // Try the broadest simple cutoffs on each side first.
    for (const value of points.sort((x,y)=>Math.abs(y-here)-Math.abs(x-here))) {
      if (value>=here) yield {key,op:"<=",value};
      if (value>here) yield {key,op:"<",value};
      if (value<=here) yield {key,op:">=",value};
      if (value<here) yield {key,op:">",value};
    }
    for (const value of factors) if (BigInt(here)%BigInt(value)===0n)
      yield {key,op:"multipleOf",value};
  }
}

// Require an actual, different value of this field that passes the
// generated validators with the rest of the sampled data unchanged.
// We never put this hypothetical state into SQLite.
function extraValue(plan,machine,{facts,sample:{before}},condition) {
  const {key,value} = condition, here = read(before,key);
  const values = typeof here==="string" ? ["","other",...plan.strings.slice(0,12)] :
    [here+1,here-1,here+2,here-2,here+value,here-value,0,1,-1,2,-2,value+1,value-1,...plan.constants.slice(0,12)];
  for (const v of distinct(values)) {
    if (!accepts(condition,v) || !facts.some(f=>f.key===key && (v===f.value)!==f.equal)) continue;
    const fields = {[key]:v};
    const context = substitute(before.context,fields,["start"]);
    const state = key.startsWith("start.") ? before.state :
      {...before.state,value:substitute(before.state.value,fields,["saved"])};
    if (read({context,state},key)!==v) continue;
    try {
      machine.protocol.context(context);
      machine.protocol.state(machine.version,state);
      return v;
    } catch { /* Outside the field's type. */ }
  }
}

export function widenWait(plan,machine,row,{handlers,snapshot,ask,questions,until,bytes}) {
  const {closed} = row, check = (x,f) => conditionTerm(plan,x,f);
  const options = [];
  for (const condition of proposals(plan,{...plan.context,...snapshot.shape},row)) {
    requireThat(performance.now()<until,"Caller wait budget reached");
    const extra = extraValue(plan,machine,closed,condition);
    if (extra===undefined) continue;
    const escape = or(questions([condition],check).violations);
    bytes -= escape.length + 64;
    if (bytes<0) break;
    options.push({condition,extra,escape});
    if (options.length===48) break;
  }
  if (!options.length) return;
  const {answers:trial} = ask(options.map(o=>o.escape));
  for (const [i,{condition,extra}] of options.entries()) {
    if (trial[i]!=="unsat") continue;
    const {active,violations} = questions([condition],check);
    const original = [], additional = [], uncovered = [];
    for (const [j,h] of handlers.entries()) {
      const x = h.vars[condition.key];
      const old = and(closed.facts.map(f=>check(h.vars[f.key],{op:f.equal ? "=" : "!=",value:f.value})));
      original.push(and([active[j],old]));
      additional.push(and([active[j],"(not "+old+")","(= "+x+" "+literal(plan,extra)+")"]));
      uncovered.push(and([h.domain,old,"(not "+check(x,condition)+")"]));
    }
    const {script,answers} = ask([...original,...additional,or(uncovered),or(violations)],
      "; Per handler: original and then additional cases (sat).\n"+
      "; Then any original case outside this class, then any exit, new work or broken class (unsat).\n");
    if (answers.slice(0,-2).includes("unsat") || answers.slice(-2).includes("sat")) continue;
    return {condition,anotherTypedValue:extra,proof:{digest:hash(script),expected:answers},script,
      scope:"Applies once idle here. Another typed value shows a wider condition. It may never reach this wait."};
  }
}

export function classText({tag,closed:{wider:{condition:{key,op,value}}}}) {
  const field = key==="saved" ? "the saved value" : key;
  const comparison = {"!=":"anything except","<":"below",">":"above","<=":"at most",">=":"at least"};
  const test = divisible(op)
    ? value===2 ? op==="multipleOf" ? "even" : "odd"
      : (op==="multipleOf" ? "divisible by " : "not divisible by ")+value
    : comparison[op]+" "+JSON.stringify(value);
  return "This holds whenever "+tag+" is idle and "+field+" is "+test+".";
}

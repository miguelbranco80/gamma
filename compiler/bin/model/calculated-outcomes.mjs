// Different labels on one terminal exit can hide different results.
// Check feasibility on the original projection, then seek each literal
// through real input histories. The two questions have different answers
// if, for example, one branch requires an unreachable saved value.
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

function literals(expr) {
  if (typeof expr==="string") return [expr];
  if (expr?.[0]!=="ite") return [];
  const a=literals(expr[2]),b=literals(expr[3]);
  return a.length && b.length ? [...new Set([...a,...b])] : [];
}

export function outcomeTerms(c,r,strings) {
  const {field,values}=c.outcomes;
  const output=c.equations.outputs.find(x=>x.field===field);
  const choices=output?.type==="String" && literals(output.formula);
  requireThat(choices && values.length>1 && values.length<=6 && r.updates[field] &&
    same(c.outcomes,{field,values}) && same(choices.filter(x=>values.includes(x)),values),
    "Changed result alternatives");
  return values.map(text=>{
    const i=strings.indexOf(text);
    requireThat(i>=0,"Unknown result label");
    return "(= "+r.updates[field]+" "+i+")";
  });
}

export function suggestOutcomes(c,r,strings,check) {
  if (!c.equations || c.values.some(x=>x.value.flag)) return;
  for (const {field,type,formula} of c.equations.outputs) {
    if (type!=="String") continue;
    const values=literals(formula);
    if (values.length<2 || values.length>6) continue;
    try {
      const terms=outcomeTerms({...c,outcomes:{field,values}},r,strings);
      const live=check(terms.map(x=>and([r.when,x])));
      const possible=values.filter((_,i)=>live[i]);
      if (possible.length>=2) return {field,values:possible};
    } catch { /* Keep the original decision example. */ }
  }
}

// Ask for two different positive results where possible, so exchanging
// them in the generated program would be visible on the same history.
export function outcomePreference(c,r) {
  const numbers=c.equations.outputs.filter(x=>["Int","Nat"].includes(x.type)).map(x=>r.updates[x.field]);
  if (numbers.length<2 || numbers.length>6) return;
  return or(numbers.flatMap((x,i)=>numbers.slice(i+1).map(y=>
    and(["(> "+x+" 0)","(> "+y+" 0)","(distinct "+x+" "+y+")"]))));
}

export function observedOutcome(target,state) {
  return !target.outcome || observed({saved:state.value},target.outcome.field)===target.outcome.value;
}

export function outcomeLines(c,examples) {
  if (!c.outcomes) return [];
  const {field,values}=c.outcomes;
  return values.map(value=>{
    const label="      "+field.replace(/^saved/,"next")+" = "+JSON.stringify(value);
    const e=examples.find(x=>x.index===c.index && same(x.target.outcome,{field,value}));
    if (!e) return label+" · no committed example found.";
    const numbers=c.equations.outputs.filter(x=>["Nat","Int"].includes(x.type));
    const fields=numbers.map(x=>x.field.replace(/^saved\.?/,"")+" = "+observed({saved:e.state.value},x.field));
    return label+" · SQLite"+(fields.length?" · "+fields.join(", "):"")+".";
  });
}

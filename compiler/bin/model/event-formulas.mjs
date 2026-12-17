// Derive a readable equation only when every use of an optional payload
// and every evaluated integer operation is safe on this source exit.
import {formulaReader} from "./decision-formula.mjs";
import {chooseString,stringErrors} from "./event-string.mjs";
import {expressionTerm} from "./decision-rule.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";

export function formulaErrors(h,strings,value,type,actual) {
  const expr=value.formula, errors=[];
  requireThat(Object.keys(value).length===1 && Array.isArray(expr) &&
    !["word","field"].includes(expr[0]),"Invalid output formula");
  if (type==="String") return stringErrors(h,strings,expr,actual);
  const [sort,term]=expressionTerm(h,expr,strings,errors);
  requireThat(type==="Bool" ? sort==="boolean" :
    ["Int","Nat","Instant","Duration"].includes(type) && sort==="number","Wrong result type");
  return [...errors,"(distinct "+actual+" "+term+")"];
}

// This filter is optional. The final proof rebuilds the obligations from
// the published equations, even for values repeated in a saved request.
export function computed(plan,h,check,variableDivisors=false) {
  let reader,textReader;
  const cache=new Map();
  return (route,term,type)=>{
    // Remote replies already split shared choices into individual public
    // cases, each with its own example. Preserve those recovery checks.
    if (!term || type==="String" && (h.from===null || h.event.includes("::"))) return;
    const key=JSON.stringify([route.when,term,type]);
    if (cache.has(key)) return cache.get(key);
    let value;
    try {
      if (type==="String") {
        textReader??=formulaReader(plan,h);
        value=chooseString(h,plan.strings,textReader.term(term),term,route.when,check);
      } else {
        reader??=formulaReader(plan,h,{variableDivisors});
        const proposal={formula:reader.term(term)};
        const bad=formulaErrors(h,plan.strings,proposal,type,term);
        if (!check([and([route.when,or(bad)])])[0]) value=proposal;
      }
    } catch { /* Keep an unsupported or inconclusive field unresolved. */ }
    cache.set(key,value);
    return value;
  };
}

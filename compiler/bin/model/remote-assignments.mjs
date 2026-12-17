// A helper may compute a field with the same test that already
// selected this reply case. Try the selected arm on its own. The
// ordinary reply proof below must still verify every field, branch,
// request, and intermediate arithmetic operation in the new formulas.
import {expressionTerm} from "./decision-rule.mjs";
import {guard} from "./event-rules.mjs";
import {eventWords} from "./event-words.mjs";
import {and} from "./induction-logic.mjs";
import {same} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

function arm(x) {
  if (!Array.isArray(x)) return {literal:x};
  if (x[0]==="field") return {key:x[1]};
  return {formula:x};
}

export function shorterAssignments(plan,h,partition,rule) {
  const {claim}=partition;
  if (claim.cells.some(c=>c.unknown.length || c.calculation)) return partition;
  const choices=claim.cells.flatMap((c,i)=>c.condition ?
    c.values.flatMap((v,j)=>v.value.formula?.[0]==="ite"?[{i,j,formula:v.value.formula}]:[]) : []);
  if (!choices.length || choices.length>24) return partition;
  try {
    h=eventWords(plan,h);
    const questions=choices.map(({i,formula})=>{
      const when=guard(h,claim.cells[i],plan.strings);
      const [,test]=expressionTerm(h,formula[1],plan.strings,[]);
      return query(and([when,test]))+query(and([when,"(not "+test+")"]));
    });
    const script=plan.smt+"(assert "+and([h.domain,h.valid])+")\n"+questions.join("");
    const answers=solve(script,{bytes:2<<20}).split("\n");
    // Sibling cases may share the same field objects before reduction.
    const cells=claim.cells.map(c=>({...c,values:c.values.map(v=>({...v}))}));
    for (const [k,{i,j,formula}] of choices.entries()) {
      const [yes,no]=answers.slice(2*k,2*k+2);
      if (yes==="sat" && no==="unsat") cells[i].values[j].value=arm(formula[2]);
      if (no==="sat" && yes==="unsat") cells[i].values[j].value=arm(formula[3]);
    }
    if (same(cells,claim.cells)) return partition;
    const result=rule(()=>cells);
    if (same(result.claim,{...claim,cells}) && same(result.excluded,partition.excluded) &&
        same(result.expected,partition.expected)) return result;
  } catch { /* Keep the original certified equations if shortening fails. */ }
  return partition;
}

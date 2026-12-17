// These are checked subexpressions of a view, never inferred from a
// missing observation. Reuse the decision evaluator for replay only.
import {evaluate} from "./decision-rule.mjs";
import {numeric} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

export const computed=r=>r.present!==undefined || r.formula!==undefined;

export function checkOption(r,state) {
  const valid=b=>requireThat(b,"Invalid optional expression");
  const path=k=>typeof k==="string" && /^saved(?:\.[a-zA-Z_]\w*)*$/.test(k);
  function binary(x,ops) {
    valid(Array.isArray(x) && x.length===3 && ops.includes(x[0]) && Number.isSafeInteger(x[2]));
    const k=x[1]?.[1];
    valid(path(k) && same(x[1],["field",k,"number"]) && (!state || numeric(state.shape[k])));
  }
  valid(r.variant===null && [r.formula,r.source,r.literal].filter(x=>x!==undefined).length===1);
  if (r.present!==undefined) {
    valid(r.tag==="Conditional");
    const inverse=r.present?.[0]==="not";
    if (inverse) valid(Array.isArray(r.present) && r.present.length===2);
    binary(inverse ? r.present[1] : r.present,["=","distinct","<","<=",">",">="]);
  } else valid(r.tag==="Some" && r.formula!==undefined);
  if (r.formula!==undefined) binary(r.formula,["+","-"]);
  if (r.source!==undefined) valid(path(r.source));
  if (r.literal!==undefined) valid(typeof r.literal==="string" || typeof r.literal==="boolean" ||
    Number.isSafeInteger(r.literal));
}

function expected(row,vars) {
  const present=row.present===undefined ? true : evaluate(row.present,vars);
  if (present===false) return {tag:"None"};
  if (present!==true) return;
  const value=row.formula ? evaluate(row.formula,vars) :
    row.source ? observed(vars,row.source) : row.literal;
  if (value!==undefined) return {tag:"Some",value};
}

export function optionAudit(views,expressions=[]) {
  requireThat(Array.isArray(expressions),"Malformed optional expression table");
  if (!expressions.length) return;
  for (const row of expressions) {
    requireThat(Array.isArray(row.to) && row.to.length<=1 &&
      Object.hasOwn(views,[row.view,...row.to].join(".")) && typeof row.state==="string" &&
      Number.isSafeInteger(row.line) && row.line>0,"Missing optional expression path");
    checkOption(row);
  }
  return (state,answers,stats)=>{
    const checked=stats.viewOptionExpressions??={comparisons:0,byRow:Array(expressions.length).fill(0)};
    for (const [i,row] of expressions.entries()) {
      if (row.state!==state.tag) continue;
      const path=[row.view,...row.to].join(".");
      const want=expected(row,{saved:state.value}), actual=observed(answers,path);
      if (want===undefined || !same(want,actual)) return {
        check:"view-option",reason:"Public option differs from the checked expression",
        state:state.tag,line:row.line,field:"views."+path,
        expected:want??{unavailable:true},actual:actual===undefined ? {absent:true} : actual,
      };
      checked.comparisons++;
      checked.byRow[i]++;
    }
  };
}

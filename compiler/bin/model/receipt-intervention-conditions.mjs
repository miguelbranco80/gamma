// An alternate start may change unrelated data as well. Ask whether a
// disagreement is possible without each fact. Check the survivors again
// in the final archived proof, without the assumptions used for search.
import {observed} from "./invariant-samples.mjs";
import {same} from "./load.mjs";
import {input,start} from "./order-formula.mjs";
import {maxTerms,proveIntervention} from "./receipt-intervention-proof.mjs";
import {inserted,result} from "./receipt-intervention-run.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {change} from "./receipt-run.mjs";

const values=s=>({start:s.start.inputs[0].init,receipt:s.direct.history.inputs[0].event.payload});

export function guidedConditions(p,plan,q,h,fields,prior,s,runs,proposal) {
  const tests=[],before=values(prior),after=values(s);
  function contrast(field,a,b,control) {
    if (a===b || typeof a!==typeof b || field.includes("#")) return;
    const ask=(op,value)=>{
      if (tests.length<maxTerms) tests.push({field,op,value,...control!==undefined && {control}});
    };
    if (typeof b==="boolean" || typeof b==="string" && plan.strings.includes(b)) ask("=",b);
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) {
      ask("=",b);
      // Prefer a tight boundary at the observed value. Adjacent integers
      // let us name the excluded side of the boundary directly.
      if (Math.abs(a-b)>1) ask(a<b?">=":"<=",b);
      ask(a<b?">":"<",a);
    }
  }
  const direct=plan.handlers.find(x=>x.from===q.from && x.event===q.direct);
  const names=[...Object.keys(h.shape).filter(start),
    ...Object.keys(direct.shape).filter(input).map(k=>"receipt"+k.slice(5))];
  for (const field of names) contrast(field,observed(before,field),observed(after,field));

  const witness=inserted(runs.edits[proposal.witness]).input;
  const seen=new Set();
  for (const [control,trial] of runs.edits.entries()) {
    const other=inserted(trial).input;
    if (!same(result(trial),result(runs.lookup)) || other.atMs!==witness.atMs) continue;
    const d=change(other.event.payload,witness.event.payload,true);
    if (!d) continue;
    const key=Object.keys(h.shape).find(k=>wire(k)===["input",...d.path].join("."));
    if (key && !seen.has(key)) {
      contrast(key,d.before,d.after,control);
      seen.add(key);
    }
  }
  if (!tests.length || proposal.tests.length===maxTerms) return proposal;
  const {needed}=proveIntervention(p,plan,q,h.event,fields,{tests});
  const keep=proposal.tests.slice();
  for (const x of needed) if (keep.length<maxTerms && !keep.some(y=>y.field===x.field)) keep.push(x);
  return {...proposal,tests:keep};
}

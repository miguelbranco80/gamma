// Keep the order of evaluation explicit. Both entries and stays in a
// replay share the clock sampled for the reply.
import {show} from "./decision-formula-text.mjs";
import {duration} from "./event-rule-text.mjs";
import {same} from "./load.mjs";

const name=f=>f==="saved"?"value":f.slice(6);

function display(x,event) {
  if (!Array.isArray(x)) return x;
  const [op,a,b]=x;
  if (op==="field") return [op,a.startsWith("saved")?name(a):a.replace(/^input/,event??"reply"),b];
  return [op,...x.slice(1).map(t=>display(t,event))];
}

function equation(x,event,shape) {
  const text=t=>show(display(t,event));
  // The lower and upper selections are a clamp only with ordered ends.
  if (x?.[0]==="ite") {
    const [,test,low,rest]=x, target=test?.[1], limit=rest?.[2];
    if (low===0 && ["<","<="].includes(test?.[0]) && test[2]===0 &&
        rest?.[0]==="ite" && [">",">="].includes(rest[1]?.[0]) &&
        same(rest[1][1],target) && same(rest[1][2],limit) && same(rest[3],target) &&
        limit?.[0]==="field" && shape[limit[1]]==="Nat")
      return "clamp("+text(target)+", 0, "+text(limit)+")";
  }
  return text(x);
}

export function foldLines({claim,commit}) {
  if (commit?.status!=="proved" || !commit.fold) return [];
  const {fields,fixed,facts,rules,source}=commit.fold, [base,...steps]=rules;
  const [{to,arm}]=claim.cells;
  const lines=["      Proved at commit for any number of earlier "+claim.fifo.possible.join(" and ")+" inputs",
    "        Each runs once in arrival order. Commit "+to+" with no new requests.",
    "        Start with "+fields.map((f,i)=>name(f)+" = "+equation(base.values[i],undefined,source.rows[0].shape)).join(", ")+"."];
  for (const [j,r] of steps.entries()) {
    const edits=fields.flatMap((f,i)=>same(r.values[i],["field",f,"number"])?[]:
      [name(f)+" = "+equation(r.values[i],r.event,source.rows[j+1].shape)]);
    lines.push("        "+r.event+" · "+(edits.join(", ")||"no value changes")+" · "+
      (r.entered?"restart ":"keep ")+arm.event);
  }
  const always=fixed.map(f=>name(f)+" stays equal to "+equation(base.values[fields.indexOf(f)],undefined,source.rows[0].shape));
  for (const f of fields) {
    const lower=facts.some(x=>x.field===f && !x.limit);
    const upper=facts.filter(x=>x.field===f && x.limit);
    if (lower && !upper.length) always.push("0 ≤ "+name(f));
    for (const {limit} of upper) always.push((lower?"0 ≤ ":"")+name(f)+" ≤ "+name(limit));
  }
  if (always.length) lines.push("        Throughout replay · "+always.join(" · "));
  lines.push("        Only the last entry’s "+arm.event+" timer remains, due "+duration(arm.delayMs)+" after the reply.");
  return lines;
}

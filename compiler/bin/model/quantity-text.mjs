import {same} from "./load.mjs";
import {checkedQuantities} from "./quantity.mjs";
import {auditComparison} from "./quantity-runs.mjs";

const cap=({key,minus,offset})=>[key,minus,offset].filter(Boolean).join(" − ");
const list=xs=>xs.length<2?xs[0]:xs.slice(0,-1).join(", ")+" and "+xs.at(-1);
const name=key=>key.replace(/^saved\./,"");

function statement({state,event,to,field,upper,lower,filters,factor,extra,gates}) {
  const lines=["Proved · "+state+" + "+event+" · Before replay, enter "+to+
    " exactly when this rule permits a positive amount."];
  const conditions=filters.map(([a,b])=>a+" = "+b);
  const exact=!extra && lower && !lower.strict && upper.some(t=>cap(t)===lower.key);
  if (lower) conditions.push(name(field)+(exact?" = ":lower.strict?" > ":" ≥ ")+lower.key);
  for (const {key,above} of gates??[]) conditions.push(key+" > "+above);
  if (factor>1) conditions.push(name(field)+" is a multiple of "+factor);
  const bounds=list(upper.map(cap));
  if (extra) lines.push("Choose the largest "+name(field)+" up to "+extra+
    " above the smallest of "+bounds+".");
  else lines.push("Choose the largest "+name(field)+" no greater than "+bounds+".");
  if (conditions.length) lines.push("Also require "+list(conditions)+".");
  return lines;
}

function examples({claim,trials}) {
  const lines=[];
  for (const t of trials) {
    const x=auditComparison(claim,t);
    const change="SQLite · Only "+t.key+" changed, from "+x.from+" to "+x.to+". ";
    if (x.before===x.after) {
      if (same(t.before.state,t.after.state))
        lines.unshift(change+"Same "+claim.to+" record with "+name(claim.field)+" = "+x.after+".");
    } else lines.push(change+name(claim.field)+" = "+x.before+" → "+
      (x.after??t.after.state.tag)+".");
  }
  return lines;
}

export function quantityLines(e,digest,short=false) {
  const rows=checkedQuantities(e,digest);
  if (!rows.length) return [];
  if (!short) return rows.flatMap(row=>[...statement(row.claim),...examples(row)]);
  const [row]=rows, lines=statement(row.claim);
  const concrete=examples(row);
  const example=concrete.find(s=>s.includes(". Same "))??(row.claim.extra && concrete[0]);
  return example?[...lines,example]:lines;
}

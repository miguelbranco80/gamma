import {join} from "node:path";
import {checkedCorrections} from "./corrections.mjs";
import {same} from "./load.mjs";
import {wire} from "./receipt-origin-model.mjs";

const op={"<=":"≤",">=":"≥",distinct:"≠"};
const tail=k=>wire(k).split(".").slice(1).join(".");
const field=k=>tail(k)||"value";
const tag=event=>event.split("::")[1];
const qual=(name,key)=>name+(tail(key)?"."+tail(key):"");
const symbol=(q,s)=>s==="start"?wire(q.start):s==="sent"?"the queued amount":"latest";

function equation(choice,reply,{source,field}) {
  if (source==="reply") return qual(tag(reply),field);
  if (source==="min" || source==="max")
    return "the "+(source==="min"?"smaller":"larger")+" of latest and "+qual(tag(reply),field);
  return symbol(choice,source);
}

function condition(choice,row,action) {
  const tests=(row.sufficient??row.conditions).map(t=>
    field(t.field)+" "+(op[t.op]??t.op)+" "+symbol(choice,t.source));
  const when=row.exact?(tests.length?" exactly when ":" on every such decision"):" requires ";
  return row.event+" in "+row.from.join("/")+" · "+action+when+tests.join(" and ")+".";
}

// Never imply that the named number was the only change if a second
// payload member varied. Every execution starts from the identical prefix.
function outcomes(q) {
  const rows=q.trials.slice(1);
  const a=rows[0]?.observed.answer;
  if (!a || !rows.every(t=>t.observed.answer?.event===a.event) || Object.keys(a.values).length!==1) return;
  const k=Object.keys(a.values)[0];
  const payload=t=>t.commits.at(-1).input.event.payload;
  if (k!=="input" && (wire(k).split(".").length!==2 ||
      !rows.every(t=>same(Object.keys(payload(t)),[field(k)])))) return;
  const groups=Map.groupBy(rows,t=>t.observed.answer.to);
  return "SQLite · "+[...groups].map(([to,runs])=>tag(a.event)+" "+
    runs.map(t=>t.observed.answer.values[k]).sort((a,b)=>a-b).join(", ")+" → "+to).join(". ")+".";
}

function lines(q,brief) {
  const {choice:c,operation,sent,rows:[queue,...receipts]}=q.claim;
  const obs=q.trials[0].observed;
  const source=queue.sources[0];
  const key=c.key?" with "+qual(c.event,c.key.id)+" = "+wire(c.key.start):"";
  const rows=[
     "Proved on committed steps · latest is the last handled "+qual(c.event,c.input)+key+", or "+wire(c.start)+" before any."
  ];
  if (queue.exact || queue.conditions.length) rows.push(condition(c,queue,"queue "+operation));
  rows.push("Queued "+qual(operation,sent)+" = "+equation(c,queue.event,source)+".");
  const seen=q.trials.slice(1).map(t=>t.observed.answer);
  const eligible=receipts.filter(r=>r.unique && r.possible && (r.exact || r.conditions.length) &&
    seen.some(a=>a.event===r.event && a.to===r.terminal));
  for (const r of brief?eligible.slice(0,1):eligible)
    rows.push(condition(c,r,"enter "+r.terminal));
  const offer=Object.entries(obs.offered).map(([k,v])=>field(k)+" "+v).join(", ");
  rows.push("SQLite · "+tail(c.start)+" "+obs.start+" → "+c.event+" "+obs.revisions.join(", then ")+
    " → "+tag(queue.event)+"("+offer+") → "+operation+" "+obs.sent+".");
  const answers=outcomes(q);
  if (answers) rows.push(answers);
  return rows;
}

export function correctionLines(e,out,brief=false) {
  const checks=checkedCorrections(e,out && join(out,"current"));
  // A brief cannot silently pick a launch field or key when several
  // correction histories explain the same observed order.
  if (brief && checks.length!==1) return [];
  return checks.flatMap(q=>lines(q,brief));
}

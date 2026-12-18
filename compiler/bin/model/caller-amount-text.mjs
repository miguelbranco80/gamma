import {join} from "node:path";
import {auditPair} from "./caller-amount-runs.mjs";
import {checkedCallerAmounts} from "./caller-amounts.mjs";
import {observed} from "./invariant-samples.mjs";
import {wire} from "./receipt-origin-model.mjs";

function lines(q,r) {
  const name=k=>q.event+wire(k).slice(5);
  const target=q.operation+wire(q.sent).slice(4),input=name(r.input);
  const key=r.key?" with "+name(r.key.input)+" = "+wire(r.key.start):"";
  const op=r.min && r.max?"matches both":r.min?"takes the lower of":"takes the higher of";
  const pair=r.which==="first"?"first and current":"previous and current";
  const lines=["Proved · "+target+" "+op+" "+pair+" "+input+key+"."];
  lines.push("At each queue in a fresh run, the two handled submissions "+
    (r.different.length?"must differ on "+r.different.map(name).join(" and "):"both qualify")+".");
  const {before,after}=q.runs;
  if (after && q.runs.input===r.input) {
    const numbers=t=>t.inputs.slice(1).map(i=>observed({input:i.event.payload},r.input)).join(", ");
    const middle=observed({input:after.inputs[2].event.payload},r.input);
    lines.push("SQLite · "+input+" ["+numbers(before)+"] queued "+auditPair(q,before)+
      ". Inserting "+middle+" before the last submission queued "+auditPair(q,after)+".");
  }
  return lines;
}

export function callerAmountLines(e,out,brief=false) {
  const answer=[];
  for (const q of checkedCallerAmounts(e,out && join(out,"current"))) {
    const rows=q.rows.filter(r=>r.min || r.max);
    if (brief) {
      if (rows.length!==1) continue;
      return lines(q,rows[0]);
    }
    for (const r of rows) answer.push(...lines(q,r));
  }
  return answer;
}

import {join} from "node:path";
import {checkedInterventions} from "./receipt-interventions.mjs";
import {inserted,result} from "./receipt-intervention-run.mjs";
import {change} from "./receipt-run.mjs";

const show=x=>JSON.stringify(x);
const via=q=>q.loss.endsWith("::TimedOut")?"timeout":"owner loss";

function required(event,needed) {
  return needed.map(({key,other,equal,later,field,op,value})=>field?
    (field.replace(/^input(?=\.|$)/,event)+" "+op+" "+show(value)):typeof later==="boolean"?
    event+" clock"+(later?" > ":" ≤ ")+"loss clock":event+key.slice(5)+(equal?" = ":" ≠ ")+other);
}

export function interventionLines(e,out) {
  const rows=checkedInterventions(e,out && join(out,"current"));
  if (!rows.length) return [];
  const lines=["Same saved state, arguments and receipt. Both paths commit and return views. Clocks may differ."];
  for (const {q,event,runs,answer,proposal,search} of rows) {
    lines.push(q.from+" · "+q.direct+" vs "+q.recovered+" in "+q.checking+" after "+via(q)+".",
      "Without an intervening decision the views agree. Now insert exactly one "+event+" while the read is pending, with no other decisions.");
    const {witness}=proposal;
    if (witness!==undefined) {
      const trial=runs.edits[witness];
      const d=change(result(runs.lookup),result(trial));
      const payload=inserted(trial).input.event.payload;
      const wait=inserted(trial).input.atMs-trial.commits.at(-3).input.atMs;
      if (search?.sample) lines.push("Replayed with start "+show(search.sample.start.inputs[0].init)+
        " and receipt "+show(search.sample.direct.history.inputs[0].event.payload)+".");
      lines.push("SQLite · Inserting "+event+(payload===undefined?"":" "+show(payload))+
        (wait?" after "+wait+" ms":"")+" changed "+d.path.join(".")+" from "+show(d.before)+" to "+show(d.after)+".");
    }
    if (answer.all==="equal") lines.push("Proved · The public views still agree.");
    else if (answer.all==="different") lines.push("Proved · The public views can no longer all agree.");
    else if (answer.needed?.length) {
      const facts=required(event,answer.needed);
      lines.push("Proved · Any difference requires "+facts.join(" and ")+".");
      if (answer.forced) {
        const {path,before,after}=answer.forced;
        lines.push("Proved · If the direct reply shows "+path+" = "+show(before)+
          ", those conditions force "+path+" = "+show(after)+" after lookup.");
      }
    } else if (witness===undefined) lines.push("Equality remains open even though the tested inputs agreed.");
  }
  lines.push("These comparisons assume the named replies. They do not establish what the service stored.");
  return lines;
}

// Keep a single loss, its original receipt and one edited run together.
// Full output covers other losses and the individual field proofs.
export function interventionHighlight(e,out) {
  const rows=checkedInterventions(e,out && join(out,"current"));
  const row=rows.find(r=>r.proposal.witness!==undefined);
  if (!row) return [];
  const {q,runs,event,proposal}=row;
  const edit=runs.edits[proposal.witness],c=edit.commits;
  const last=c.at(-1).input.event;
  const caller=inserted(edit).input,delay=caller.atMs-c.at(-3).input.atMs;
  const d=change(result(runs.lookup),result(edit));
  const lines=[
    q.direct+" in "+q.from+" vs "+q.recovered+" in "+q.checking+" after "+via(q)+".",
    "Same state, arguments and receipt. Both paths commit and return views. Clocks may differ.",
    "Proved · Without an intervening decision the views agree. Insert one "+event+" while the read is pending.",
    "SQLite · start "+show(c[0].input.init)+" · receipt "+show(last.payload)+".",
    "One "+event+(caller.event.payload===undefined?"":" "+show(caller.event.payload))+
      (delay?" after "+delay+" ms":"")+" changed "+d.path.join(".")+" from "+show(d.before)+" to "+show(d.after)+"."
  ];
  if (row.answer.needed?.length) {
    const facts=required(event,row.answer.needed);
    lines.push("Proved · Any difference requires "+facts.join(" and ")+".");
    const f=row.answer.forced;
    if (f) lines.push("Proved · Under those conditions a direct "+f.path+" of "+show(f.before)+
      " forces "+show(f.after)+" on lookup.");
  }
  return lines;
}

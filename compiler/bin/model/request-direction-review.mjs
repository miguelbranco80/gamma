// The earlier record pass chooses which fields to ask about. Its
// equalities are never premises of the independent difference proof.
import {join} from "node:path";
import {numeric} from "./induction-logic.mjs";
import {hash,requireThat} from "./load.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {readInfluenceReview} from "./reply-influence-review.mjs";
import {requestDirections,checkedDirections} from "./request-direction.mjs";
import {directionTrials} from "./request-direction-run.mjs";
import {describe,rule} from "./request-direction-text.mjs";

const stamp=({evidence,...fields})=>hash(JSON.stringify(fields));
const saved=r=>r.name && r.kind==="write" && r.source.split(".")[0]==="saved";
const key=(r,a,b,type)=>JSON.stringify([r.from,r.event,r.operation,a,b,type]);
function eligible(e) {
  const f=e.currentInduction,x=e.currentExecutions,r=e.requestRecords;
  if (r?.status!=="analyzed" || x?.status!=="sampled" || f?.status!=="proved" || !f.digest ||
      !f.proof?.digest || f.outgoing?.status!=="analyzed" || r.digest!==f.digest ||
      x.program.digest!==f.digest || r.induction!==f.proof.digest || r.outgoing!==f.outgoing.proof?.digest ||
      f.assignments?.open!==0 || f.assignments?.unlisted!==0 || f.guards?.checked!==f.guards?.branches) return;
  const fields=new Set();
  for (const row of r.rows.filter(saved)) for (const {a,b,type} of row.fields)
    if (numeric(type)) fields.add(key(row,a,b,type));
  if (fields.size) return fields;
}

function check(e,report,out) {
  const pending=eligible(e);
  const rows=checkedDirections(report.analysis,e.currentInduction?.digest,out && join(out,"current"));
  requireThat(pending && rows.length && pending.size===rows.length &&
    report.records===hash(JSON.stringify(e.requestRecords)) &&
    rows.every(r=>pending.delete(key(r,r.sent,r.saved,r.type))),"Different numeric record inventory");
  const pairs=report.replies?readInfluenceReview(e,out):[];
  requireThat(!report.replies || pairs.length && report.replies===e.replyInfluence.evidence,
    "Missing paired read decisions");
  const checks=pairs.map(x=>x.r);
  const {groups,attempts}=report.trials;
  requireThat(groups.reduce((n,g)=>n+g.samples.length,0)<=attempts &&
    groups.every(g=>rows[g.row]?.bounds && g.samples.length && checks.some(q=>
      q.state===g.state && q.route===g.route && q.line===g.line && q.event===g.reply && q.field===g.field &&
      q.to===rows[g.row].from)),"Mismatched numeric replay");
  return {rows,checks};
}

export async function reviewDirections(compiler,file,e,out) {
  if (!eligible(e)) return;
  const dir=out && join(out,"current");
  const analysis=await requestDirections(compiler,file,e.currentInduction,dir);
  if (analysis?.status!=="analyzed") return analysis;
  try {
    const pairs=readInfluenceReview(e,out);
    const examples=pairs.flatMap(({x})=>x?[x]:[]);
    const report={status:"analyzed",analysis,records:hash(JSON.stringify(e.requestRecords)),trials:{groups:[],attempts:0}};
    if (examples.length) {
      report.replies=e.replyInfluence.evidence;
      report.trials=await directionTrials(compiler,file,analysis,e.replyInfluence.analysis,examples,dir);
    }
    check(e,report,out);
    return {...report,evidence:stamp(report)};
  } catch (err) {
    return {status:err instanceof RequestMismatch?"disagreement":"unverified",error:err.message.slice(0,180)};
  }
}

function highlight(rows,trials) {
  for (const {row,samples} of trials.groups) {
    const d=rows[row],field=d.operation+"."+wire(d.sent).slice(5);
    for (const [n,points] of Map.groupBy(samples,s=>s.saved)) {
      const sent=points.flatMap(s=>s.call?[s.sent]:[]);
      if (![n-1,n,n+1].every(v=>Number.isSafeInteger(v) && sent.includes(v))) continue;
      return ["SQLite · With "+wire(d.saved)+" = "+n+", the adapter received "+field+" = "+(n-1)+", "+n+" or "+(n+1)+"."];
    }
  }
  for (const d of rows) {
    if (!d.bounds || d.bounds.lower===d.bounds.upper && d.bounds.lower==="0") continue;
    const text=rule(d);
    if (text.startsWith("Proved") && !text.includes("two quantities"))
      return [d.event+" · "+text];
  }
  return [];
}

export function directionLines(e,out,brief=false) {
  const report=e.requestDirections;
  try {
    if (report?.status!=="analyzed" || report.evidence!==stamp(report)) return [];
    const {rows,checks}=check(e,report,out);
    if (brief) return highlight(rows,report.trials);
    return ["Amounts sent compared with the saved value before each decision.",
      ...describe(rows,checks,report.trials),
      "Bounds apply to successful queues. The adapter runs use simulated services."];
  } catch {return [];}
}

// Pair the whole-read proof with field answers from the very same build.
// A literal label alone tells us nothing about the rest of a view.
import {checkedReads,readInventory} from "./read-safety.mjs";
import {checkedCoverage} from "./reply-coverage.mjs";

export function readResults(reads,coverage,digest,e) {
  if (!readInventory(reads,digest)) return;
  const closed=checkedReads(reads,digest), names=new Set(closed.map(row=>row.view));
  const open=reads.versions.filter(r=>!names.has(r.view)).map(r=>{
    const arm=r.arms.find(a=>a.status==="open");
    return {view:r.view,state:arm?.state,line:arm?.line,reason:arm?.reason??r.reason};
  });
  const result={views:closed.map(r=>r.view),states:reads.states.length,open};
  const c=checkedCoverage(coverage,digest,e);
  if (c?.totals.rows) {
    const answers=c.answers.filter(a=>a.method!=="open");
    const hits=answers.filter(a=>names.has(a.field.split(".")[0]));
    const count=xs=>new Set(xs.map(x=>JSON.stringify([x.state,x.event,x.field.split(".")[0]]))).size;
    result.replies={questions:c.totals.rows,answers:answers.length,covered:hits.length,
      reads:count(answers),coveredReads:count(hits)};
  }
  return result;
}

export function readResultLines(reads,coverage,digest,e) {
  const r=readResults(reads,coverage,digest,e);
  if (!r) return [];
  const lines=[];
  if (r.views.length) lines.push("Whole reads · valid results for "+r.views.join(", ")+" across all "+r.states+
    " states on freshly committed, validated SQLite data.",
    "  Assumes this build and Node limits, an existing ticket with the right owner, a working store and sufficient resources.");
  for (const row of r.open) lines.push("Whole read open · "+row.view+
    (row.state?" in "+row.state+" L"+row.line:"")+". "+(row.reason??"Incomplete view proof")+".");
  if (r.replies) {
    const {covered,answers}=r.replies;
    if (answers) lines.push("  "+covered+" of "+answers+" answered reply fields have a proof for the entire read on fresh data.");
  }
  return lines;
}

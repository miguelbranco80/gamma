import {join} from "node:path";
import {same} from "./load.mjs";
import {question} from "./receipt-equation.mjs";
import {checkedReceiptViews,visible} from "./receipt-views.mjs";

const via=q=>q.loss.endsWith("::TimedOut")?"timeout":"owner loss";
const compare=r=>r.q.from+" · "+r.q.direct+" vs "+r.q.recovered+" in "+r.q.checking+" after "+via(r.q);

function direction(a) {
  const [first,second]=a.directToLookup?["directly","after lookup"]:["after lookup","directly"];
  const value=a.value?.tag==="Some"?"Some("+JSON.stringify(a.value.value)+")":
    a.value?.tag==="None"?"None":JSON.stringify(a.value);
  return a.path+" = "+value+" "+first+" implies the same "+second+".";
}

export function receiptViewLines(e,out) {
  const rows=checkedReceiptViews(e,out && join(out,"current"));
  if (!rows.length) return [];
  const lines=["Same saved state, arguments and receipt. Both paths commit and return views with no intervening decision. Clocks may differ."];
  for (const r of rows) {
    lines.push("  "+compare(r));
    if (r.all==="equal") lines.push("    Proved · All public views agree.");
    if (r.all==="different") lines.push("    Proved · The public views cannot all agree.");
    if (r.all!=="equal") {
      for (const x of r.outcomes) if (x.relation!=="open" && (r.outcomes.length>1 || r.all==="open"))
        lines.push("    Proved · "+x.path+(x.relation==="equal"?" always agrees.":" always differs."));
      for (const a of r.implications) if (a.directToLookup!==a.lookupToDirect)
        lines.push("    Proved · "+direction(a));
      if (r.all==="open") lines.push(r.matching===r.pairs?"    Overall equality remains open.":
        r.matching?"    SQLite · Some pairs agreed and others differed.":"    SQLite · The views differed on every sampled pair.");
    }
  }
  lines.push("These comparisons assume the named replies. They do not establish what the service stored.");
  return lines;
}

// The same receipt may take another path, with a different public
// answer, after another kind of loss. Show scope and result together.
function hint(row,claim) {
  return [compare(row)+". Same state, inputs and receipt.",
    "Proved · If both return views without intervening decisions, "+claim];
}

// Keep the implication next to the two histories that refute its
// converse. Neither reachability nor a failure follows from SAT alone.
export function receiptViewHint(e,out) {
  const rows=checkedReceiptViews(e,out && join(out,"current"));
  if (!rows.length) return;
  const s=e.receiptAsymmetry?.rows?.[0]?.sample;
  if (!s) {
    const r=rows.find(x=>x.all==="different");
    if (r && rows.every(x=>x.q.from===r.q.from && x.q.direct===r.q.direct &&
        x.q.recovered===r.q.recovered && x.q.checking===r.q.checking))
      return hint(r,"the public views cannot all agree.");
    return;
  }
  const r=rows.find(x=>same(x.q,question(s)));
  if (!r) return;
  for (const a of r.implications) {
    const matches=x=>same(visible(x.ending,a.path),a.value);
    if (a.directToLookup===a.lookupToDirect || !matches(s.control.direct) ||
        !matches(s.control.recovered) || matches(s.direct)!==a.lookupToDirect ||
        matches(s.recovered)!==a.directToLookup) continue;
    return hint(r,direction(a));
  }
}

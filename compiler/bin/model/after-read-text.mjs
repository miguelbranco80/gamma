// Keep the first lookup outcome and a later, hypothetical response
// separate. These are replayed histories for a particular receipt.
import { same } from "./load.mjs";
import { retryCountLines } from "./retry-counts.mjs";

function label(end) {
  const shown = Object.values(end.views);
  const v = shown.length===1 ? shown[0] : undefined;
  const tag = typeof v?.tag==="string" && Object.keys(v).every(k=>k==="tag" || k==="value") ? v.tag : undefined;
  const text = typeof v==="string" && v.length<28 ? JSON.stringify(v) : tag??end.state.tag;
  return text+(end.terminal ? " (final)" : "");
}

const loss = r=>r.loss==="TimedOut" ? "timeout" : "reopening";
const when = dt=>dt%1000===0 ? dt/1000+"s" : dt+"ms";
const changed = r=>r.follow?.kind===r.read.kind && !same(r.read.payload,r.follow.payload);

function step(r) {
  const first = r.next?.event.kind;
  const timer = r.next?.event.timerId ? " after "+when(r.next.atMs-r.trace[r.prefix+1].atMs) : "";
  const start = first ? first+timer+" → " : "";
  if (r.follow) {
    const note = changed(r) ? " with different arguments" : "";
    return start+r.follow.kind+note+(r.later ? " → "+r.later.tag+" → "+label(r.later.answer) : "");
  }
  if (r.afterNext && (r.afterNext.terminal || !same(r.afterRead.views,r.afterNext.views))) return start+label(r.afterNext);
}

function summary(rows,brief) {
  const [r] = rows;
  const decisions = new Map(), steps = new Map();
  for (const row of rows) {
    const outcome = label(row.afterRead);
    if (!decisions.has(outcome)) decisions.set(outcome,new Set());
    decisions.get(outcome).add(row.answer);
    const action = step(row);
    if (action) {
      if (!steps.has(action)) steps.set(action,new Set());
      steps.get(action).add(row.answer);
    }
  }
  const heading = r.read.kind+" after "+r.write.kind+" "+loss(r);
  const all = map=>[...map].map(([s,tags])=>[...tags].join(" or ")+" → "+s);
  if (!brief) return [heading+" · SQLite examples",...all(decisions).map(t=>"  "+t+"."),
    ...all(steps).map(t=>"  "+t+".")];
  const info = all(decisions).join(". ")+".";
  // A later claim of the same lookup can take a different exit.
  const prefix="SQLite example · ";
  const lines = [prefix+heading+" · "+info];
  if (lines[0].length>126) lines.splice(0,1,...all(decisions).map(x=>prefix+r.read.kind+" after "+loss(r)+" · "+x+"."));
  // A timer and a button can lead to the same operation. Show both.
  const actions = all(steps);
  if (actions.length) lines.push(...(actions.join(". ").length<125 ? [actions.join(". ")+"."] : actions.map(x=>x+".")));
  return lines;
}

function display(report,brief) {
  if (!report) return [];
  if (report.status==="disagreement") return ["SQLite lookup disagreement. "+report.error];
  if (report.status!=="sampled") return [];
  const lines = [], routes = new Map();
  for (const r of report.rows) {
    if (r.instead) {
      const repeat = r.write.kind===r.instead.kind && same(r.write.payload,r.instead.payload);
      lines.push(repeat ? "After "+loss(r)+" · "+r.write.kind+" reached the adapter a second time with the same arguments." :
        "After "+r.write.kind+" "+loss(r)+" · the adapter received a new write to "+r.instead.kind+".");
    }
    if (!r.read) continue;
    const id = JSON.stringify([r.trace.slice(0,r.prefix),r.write,r.loss,r.read]);
    if (!routes.has(id)) routes.set(id,[]);
    routes.get(id).push(r);
  }
  for (const rows of routes.values()) {
    lines.push(...summary(rows,brief));
    if (brief) break;
  }
  return [...new Set(lines)];
}

export function afterReadShort(report) {
  const lines = display(report,true);
  const [count] = retryCountLines(report?.status==="sampled" && report.retryCounts,true);
  return count ? [count,...lines.slice(0,1)] : lines.slice(0,3);
}
export const afterReadFull = report=>[...display(report,false),...retryCountLines(report?.status==="sampled" && report.retryCounts,false)];

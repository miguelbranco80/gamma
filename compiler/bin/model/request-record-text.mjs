// Show surprising combinations before unconditional-looking copy rules.
// The short report requires a concrete issue of the command in SQLite.
import { wireKey } from "./load.mjs";

const target = r=>r.operation+r.request.slice(4);
const who = r=>r.event??"Start";
const sameHandler = (a,b)=>a.from===b.from && a.event===b.event;
const wire = s=>s.split(".").map(wireKey).join(".");
const suffix = f=>f.path ? "."+f.path : "";
const subject = (r,f)=>target(r)+suffix(f);
const sent = (r,k)=>r.operation+wire(k).slice(4);

function contrast(result,r,f) {
  const {trace,attemptId,actual,original} = f.different;
  const peers = result.rows.filter(x=>x.complete && sameHandler(x,r));
  const calls = result.traces[trace].requests;
  const previous = peers.find(x=>x.operation===r.operation && x.request===r.request && x.source.split(".")[0]==="saved");
  const other = peers.find(x=>x.operation!==r.operation && x.source===r.source && x.name===r.name &&
    calls.some(c=>c.kind===x.operation && c.attemptId!==attemptId));
  if (r.source.split(".")[0]==="input" && previous && other) {
    return who(r)+" · "+target(r)+" copies "+previous.source+" and "+target(other)+" copies "+r.source+". The two differed in SQLite.";
  }
  const a = JSON.stringify(actual), b = JSON.stringify(original);
  const label = who(r)+" · "+subject(r,f);
  const link = f.sibling ? " = "+sent(r,f.sibling) : "";
  const matches = r.fields.filter(x=>x.equal).map(x=>x.path);
  const end = matches.length && matches.length<=3 ? " Matched on "+matches.join(", ")+"." : "";
  const note = label+link+" was "+a+" with "+wire(f.b)+" "+b+".";
  return note.length<=126 ? note+(note.length+end.length<=126 ? end : "") :
    label+link+" differed from "+wire(f.b)+" in SQLite.";
}

function changes(result) {
  const lines = [];
  for (const r of result.rows) {
    if (r.complete) continue;
    // A record replaced entirely by new input naturally differs from
    // its prior value. Focus on partial matches and divergent sources.
    if (r.source.split(".")[0]==="saved" && result.rows.some(x=>sameHandler(r,x) &&
        x.operation===r.operation && x.request===r.request && x.source.split(".")[0]==="input" && x.complete)) continue;
    const f = r.fields.find(x=>x.different);
    if (f) lines.push({text:contrast(result,r,f),
      rank:r.fields.some(x=>x.equal) || f.sibling ? 0 : r.kind==="write" ? 1 : 2});
  }
  return lines.sort((a,b)=>a.rank-b.rank).map(x=>x.text);
}

export function recordShort(result) {
  if (result?.status!=="analyzed") return [];
  const [change] = changes(result);
  if (change) return [change];
  const r = result.rows.find(x=>x.name && x.complete && x.witness && x.kind==="write");
  if (!r) return [];
  const fields = r.fields.map(x=>x.path);
  const extra = fields.length<=4 ? " ("+fields.join(", ")+")" : "";
  return [who(r)+" · When queued, "+target(r)+" matches "+r.source+extra+"."];
}

export function recordFull(result) {
  if (!result) return [];
  if (result.status==="disagreement") return ["Queue and field analysis disagree. "+result.disagreement.error];
  if (result.status!=="analyzed") return ["Request record check unavailable. "+result.error];
  const lines = changes(result);
  const proved = result.rows.filter(r=>r.complete && r.name);
  if (proved.length) {
    lines.push("When queued from a fresh instance, every field of these records agrees");
    for (const r of proved) lines.push("  "+(r.from ? r.from+" on " : "")+who(r)+" · "+
      target(r)+" = "+r.source+" ("+r.name+")"+(r.witness ? " · also seen in SQLite" : ""));
  }
  return lines;
}

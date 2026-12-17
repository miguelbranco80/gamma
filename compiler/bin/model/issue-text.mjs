import { issueOriginLines } from "./issue-origins-text.mjs";

function span(ms) {
  const [scale,unit] = [[86400000,"d"],[3600000,"h"],[60000,"min"],[1000,"s"],[1,"ms"]]
    .find(([scale])=>ms%scale===0);
  return ms/scale+unit;
}

const subject = r => r.operation + (r.event ? " on " + r.event + " in " + r.state : " on init");
const label = k => k === "safe_until" ? "its cutoff" : k === "saved" ? "the saved instant" : k;
const exact = f => f.status === "proved" && f.possible.length === 1 ? f.possible[0] : undefined;

export function shortDispatchWindows(report) {
  const windows = report?.windows;
  if (report?.status!=="analyzed" || !windows?.digest || windows.digest!==report.program?.digest) return [];
  for (const row of windows.rows) {
    if (row.status!=="proved" || !row.laterSites.length || !row.proof?.digest ||
        row.proof.expected?.join(" ")!=="sat unsat" || !Number.isSafeInteger(row.offsetMs) ||
        row.offsetMs<=0 || row.example?.safeUntilMs-row.example?.atMs!==row.offsetMs) continue;
    const events = new Set(row.firstSites.map(s=>s.event ?? "init"));
    const origin = events.size===1 ? " ("+[...events][0]+")" : "";
    const line = row.operation+" · All sends share a cutoff per fresh start, "+span(row.offsetMs)+
      " after the first queueing decision";
    if (line.length<126) return [line+(line.length+origin.length<126 ? origin : "")+"."];
  }
  return [];
}

// The queue and the handoff have different cutoffs at equality. Never
// report a weaker conditional bound beside a stronger queue guarantee.
export function visibleBounds(report,facts,kind,only) {
  const result = report?.[kind], windows = report?.windows;
  if (report?.status!=="analyzed" || !result?.digest || result.digest!==report.program?.digest ||
      result.digest!==windows?.digest) return [];
  if (kind==="elapsed" && (!result.queueProof || result.queueProof!==report.proof?.digest)) return [];
  return result.rows.filter(r=>{
    const {operation,upperBound,spacingMs,offsetMs} = r;
    if (only!==undefined && only!==operation) return false;
    const window = windows.rows.find(w=>w.operation===operation);
    const inclusive = kind==="elapsed" && r.inclusive;
    if (r.status!=="proved" || window?.status!=="proved" || !r.windowProof || r.windowProof!==window.proof?.digest ||
        window.offsetMs!==offsetMs || window.proof?.expected?.join(" ")!=="sat unsat" ||
        ![upperBound,spacingMs,offsetMs].every(n=>Number.isSafeInteger(n) && n>0) ||
        typeof inclusive!=="boolean" ||
        BigInt(upperBound)!==1n+BigInt(offsetMs-Number(!inclusive))/BigInt(spacingMs)) return false;
    return !(facts?.status==="proved" && facts.digest===result.digest &&
        !facts.requests.some(q=>q.operation.startsWith(operation+".")) &&
        facts.requests.some(q=>q.operation===operation && Number.isSafeInteger(q.upperBound) && q.upperBound<=upperBound));
  });
}

export function elapsedLines(report,facts,brief=false,only) {
  const lines = [];
  for (const r of visibleBounds(report,facts,"elapsed",only)) {
    const {operation,upperBound,spacingMs,offsetMs} = r;
    const line = operation+" · At most "+upperBound.toLocaleString("en-US")+" queued per fresh run, ≥"+span(spacingMs)+
      " apart, if clocks never go back and timers never fire early.";
    if (brief) {
      if (line.length<=126) return [line];
      continue;
    }
    lines.push(line,"  Every retry must queue "+(r.inclusive?"at or before":"before")+" the cutoff, "+span(offsetMs)+
      " from the first queue. Counts include writes later cancelled or expired.");
  }
  return lines;
}

export function eligibleLines(report,facts,brief=false,only) {
  const lines = [];
  const queued = visibleBounds(report,facts,"elapsed",only);
  for (const {operation,upperBound,spacingMs,offsetMs} of visibleBounds(report,facts,"eligible",only)) {
    if (queued.some(q=>q.operation===operation && q.upperBound<=upperBound)) continue;
    const line = operation+" · At most "+upperBound.toLocaleString("en-US")+
      (upperBound===1?" attempt":" attempts")+" per run can reach the adapter if clocks never go back and timers never fire early.";
    if (brief) {
      if (line.length<=126) return [line];
      continue;
    }
    lines.push(line,"  Queues are ≥"+span(spacingMs)+" apart. The runner expires a request at or after "+
      span(offsetMs)+" from the first queue, even on an exact tie.",
      "  Counts distinct attempts in a fresh instance, pumping after commit. The dispatch clock must be at least the queue time."+
      " Adapter retries and recipient effects are separate.");
  }
  return lines;
}

function phrase(f,zone,example) {
  const distance = example && BigInt(example.leftMs)-BigInt(example.rightMs);
  const delta = distance ? (distance < 0n ? -distance : distance) + " ms " : "";
  if (f.left === "safe_until" && zone === "at") return "safe_until equals " + label(f.right);
  const p = example?.pump;
  const observed = p?.status === "adapter" && p.field === f.right ? " · test adapter called at " + label(f.right) :
    p?.status === "expired" && f.right === "safe_until" ? " · immediate pump returned Expired" : "";
  return (f.left === "now" ? "queued " : "safe_until ") + delta + zone + " " + label(f.right) + observed;
}

function describe(f) {
  const priority = f.left === "now" ? ["after","at"] : ["after","before"];
  const zone = priority.find(z => f.examples[z]);
  if (exact(f) && !f.examples[zone]?.pump) return "proved " + phrase(f,exact(f));
  if (zone) return "SQLite " + phrase(f,zone,f.examples[zone]);
  return f.left === "now" ? "freshness at queue time open" : "relation to " + label(f.right) + " open";
}

export function printIssueCutoffs(report) {
  if (!report || report.status === "disagreement") return;
  if (report.status !== "analyzed") {
    console.log("  The separate cutoff check at queue time produced no example.",report.error ?? "");
    return;
  }
  console.log("  Dispatch cutoffs at queue time · the dispatch check must pass strictly before the cutoff");
  const origins = issueOriginLines(report);
  for (const {line,bounds} of origins) {
    console.log("    Proved · "+line);
    for (const bound of bounds) console.log("    "+bound);
  }
  for (const line of shortDispatchWindows(report)) console.log("    Proved · "+line);
  const risk = r => r.relations.some(f => f.left === "now" ? f.examples.after || f.examples.at : f.examples.after);
  const rows = report.sends.toSorted((a,b) => Number(risk(b))-Number(risk(a)));
  for (const row of rows.slice(0,4)) {
    const [fresh,...dates] = row.relations;
    const before = origins.some(o=>o.state===row.state && o.operation===row.operation && o.before.includes(row.event));
    const facts = [before && !exact(fresh) ? "proved queued before its cutoff on fresh runs" : describe(fresh)], admission = [];
    for (const f of dates) if (f.left === "safe_until") {
      if (facts.length >= 3) { facts.push("more in --json"); break; }
      const issue = dates.find(g => g.left === "now" && g.right === f.right);
      if (exact(f) !== "at" && exact(issue)) facts.push(describe(issue));
      else if (exact(f) !== "at" && (issue.examples.at || issue.examples.after)) admission.push(describe(issue));
      facts.push(describe(f));
    }
    console.log("   ",subject(row),"·",facts.join(" · "));
    for (const example of admission) console.log("      Decision time ·",example);
  }
  if (rows.length > 4) console.log("   ",rows.length-4,"more in --json");
}

export function cutoffChanges(old,next) {
  if (old?.status !== "analyzed" || next?.status !== "analyzed") return [];
  const changes = [];
  const tied = (r,date) => r.relations.some(f =>
    f.left === "safe_until" && f.right === date && exact(f) === "at");
  for (const row of old.sends) {
    const current = next.sends.find(r => r.operation === row.operation && r.state === row.state && r.event === row.event);
    if (!current) continue;
    for (const f of row.relations) {
      if (!exact(f)) continue;
      // An unchanged relative window can hide a changed eligibility
      // guard. Omit this check only when it duplicates the cutoff check.
      if (f.left === "now" && tied(row,f.right) && tied(current,f.right)) continue;
      const now = current.relations.find(g => g.left === f.left && g.right === f.right);
      if (!now || !now.possible.some(z => z !== exact(f))) continue;
      const zone = Object.keys(now.examples).find(z => z !== exact(f));
      changes.push({ kind:"issue-cutoff",subject:subject(row),basis:zone ? "SQLite" : "source",
        lines:current.lines,left:f.left,right:f.right,from:f.possible,to:now.possible,
        text:"Previously proved " + phrase(f,exact(f)) + ". " +
          (zone ? "Candidate " + phrase(f,zone,now.examples[zone]) + "." : "The queue-time analysis no longer proves that relation.") });
    }
  }
  return changes;
}

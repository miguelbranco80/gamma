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
    const [scale,unit] = [[86400000,"d"],[3600000,"h"],[60000,"min"],[1000,"s"],[1,"ms"]]
      .find(([scale])=>row.offsetMs%scale===0);
    const line = row.operation+" · All sends share a cutoff per fresh start, "+row.offsetMs/scale+unit+
      " after the first queueing decision";
    if (line.length<126) return [line+(line.length+origin.length<126 ? origin : "")+"."];
  }
  return [];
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
  console.log("  Dispatch cutoffs at queue time · handoff can be later");
  for (const line of shortDispatchWindows(report)) console.log("    Proved · "+line);
  const risk = r => r.relations.some(f => f.left === "now" ? f.examples.after || f.examples.at : f.examples.after);
  const rows = report.sends.toSorted((a,b) => Number(risk(b))-Number(risk(a)));
  for (const row of rows.slice(0,4)) {
    const [fresh,...dates] = row.relations;
    const facts = [describe(fresh)], admission = [];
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
          (zone ? "Candidate " + phrase(f,zone,now.examples[zone]) + "." : "That relation is open.") });
    }
  }
  return changes;
}

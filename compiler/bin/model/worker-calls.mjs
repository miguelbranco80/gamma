// Compose the source proof with the SQLite worker rule checked in
// 04-bench/automatic/handoff/Claims.lean. The CLI does not run Lean.
// Each successful claim of a write consumes a pending row for good.
// The worker starts at most one adapter call for that claim.
import { methodOf, same } from "./load.mjs";
import { dispatchLines, dispatchRules } from "./write-dispatch.mjs";

const finite = n => Number.isSafeInteger(n) && n >= 0;
const name = /^[A-Za-z_]\w*\.[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/;

export function workerCalls(report) {
  if (report.files?.length !== 1 || report.status !== "analyzed") return;
  const { current, currentInduction:f, currentExecutions:x } = report.evidence;
  const graph = current?.automatic?.requests;
  if (current?.status !== "analyzed" || x?.status !== "sampled" ||
      f?.status !== "proved" || !f.digest || x.program?.digest !== f.digest ||
      !f.proof?.digest || !same(f.proof.expected,["sat","unsat"]) ||
      !Array.isArray(f.requests) || !Array.isArray(graph)) return;
  // Cross-check modes. In particular, never treat a read as a write just
  // because the graph gives it a finite number of queued requests.
  const all = new Map(f.requests.map(r => [r.operation,r]));
  if (all.size !== f.requests.length || graph.length !== all.size ||
      new Set(graph.map(r => r.operation)).size !== all.size ||
      !graph.every(r => name.test(r.operation) && all.get(r.operation)?.kind === r.kind)) return;
  const routes = [], reads = [];
  for (const group of Map.groupBy(f.requests,r=>methodOf(r.operation)).values())
    if (group.some(r=>r.kind!==group[0].kind)) return;
  for (const row of f.requests) {
    if (row.kind==="read" && row.upperBound!==0) reads.push(row.operation);
    if (row.kind !== "write") continue;
    const {operation, upperBound, withSingleReply:via} = row;
    if (upperBound !== null && !finite(upperBound)) return;
    if (!via) routes.push({operation,upperBound});
    else {
      // Only the matching remote reply retirement enters the handler,
      // including when a read has been dispatched many times.
      const source = all.get(via.trigger);
      if (!["read","write"].includes(source?.kind) || source === row ||
          !finite(via.upperBound) || via.upperBound !== source.upperBound) return;
      routes.push({operation, upperBound:via.upperBound, trigger:via.trigger});
    }
  }
  if (!routes.length && !reads.length) return;
  // Named lanes call the same method. One open lane leaves the sum open.
  const writes = [];
  for (const [operation, lanes] of Map.groupBy(routes,r => methodOf(r.operation))) {
    const sum = lanes.every(l=>finite(l.upperBound)) ? lanes.reduce((n,l)=>n+l.upperBound,0) : null;
    writes.push({operation, upperBound:finite(sum) ? sum : null,
      routes:lanes.map(l=>l.operation)});
  }
  const restart=dispatchRules(x.writeDispatch,f.digest,routes);
  return {
    status:"conditional", digest:f.digest, requires:f.proof.digest, reads, routes, writes,
    ...restart && {restart},
    scope:"One fresh instance, unchanged generated program and one continuous SQLite history across restarts.",
    rule:"Each queued write can start at most one adapter call. Each remote request can accept at most one reply, even after read retries.",
    premises:[
      "Use the supplied runner with one recovery owner and the original committed store. No restore, fork or manual outbox changes.",
      "Count entries into the adapter for the listed source method. Each handled remote reply needs a matching committed retirement.",
    ],
    limits:[
      "Recovery can follow a claim before the adapter starts. Program retries queue new attempts. An absent limit leaves the total open.",
      "The adapter or network can duplicate a write. No limit on recipient commits follows.",
    ],
  };
}

// Do not reuse display facts after a disagreement or source change.
function linked(report) {
  const stored = report.evidence.workerCalls;
  if (stored && same(stored,workerCalls(report))) return stored;
}

export function workerCallLines(report) {
  const proof = linked(report);
  if (!proof) return [];
  const lines = [proof.scope, proof.rule];
  if (proof.reads.length) lines.push("The worker can retry unanswered reads after a restart or an expired lease · "+proof.reads.join(", ")+".");
  for (const row of proof.writes) {
    const via = proof.routes.filter(r=>row.routes.includes(r.operation) && r.trigger)
      .map(r=>r.operation+" from "+r.trigger+" replies");
    const count = row.upperBound === null ? "no total proved by this check" : "at most "+row.upperBound;
    lines.push(row.operation+" adapter calls · "+count+
      (row.routes.length>1 ? " across "+row.routes.length+" lanes" : "")+
      (via.length ? " · "+via.join(", ") : "")+".");
  }
  return [...lines,...dispatchLines(proof.restart),...proof.premises,...proof.limits];
}

// All writes must follow the same dispatch rule for a single short
// description. Mixed programs receive per-route lines in the full review.
export function shortDispatch(report) {
  const rule=linked(report)?.restart;
  if (!rule) return;
  if (!rule.cutoff.length) return "No dispatch cutoff. Timeout starts at dispatch.";
  if (!rule.undated.length) return "Writes expire at safe_until.";
}

export function shortWorkerCalls(report) {
  const proof = linked(report);
  if (!proof) return;
  const preferred = new Set(report.lossLookups?.map(x=>methodOf(x.write)));
  if (!proof.writes.length) {
    const methods = [...new Set(proof.reads.map(methodOf))];
    return "SQLite can repeat an unanswered read across restarts · "+methods.join(", ")+". Check these calls are safe to repeat.";
  }
  const rows = proof.writes.filter(m=>finite(m.upperBound))
    .sort((a,b)=>Number(preferred.has(b.operation))-Number(preferred.has(a.operation)) || b.upperBound-a.upperBound);
  if (!rows.length) return;
  const [a,b] = rows;
  const counts = b ? "Write calls ≤ queued · "+a.operation+" ≤ "+a.upperBound+", "+b.operation+" ≤ "+b.upperBound :
    a.operation+" ≤ "+a.upperBound+" queued, ≤ "+a.upperBound+" adapter "+(a.upperBound===1?"call":"calls");
  return "Fresh SQLite run, one owner across restarts · "+counts+". Providers can see duplicates.";
}

// Audit the sample attached to every pinned policy witness without
// invoking the compiler or trusting the presence of a "replayed" label.
import { isDeepStrictEqual as same } from "node:util";

export const examples = policy => Object.keys(policy.paths).map(n=>n.replace(/^Reach_/,"Example_"));

function coherent(w) {
  const e = w.execution;
  if (w.exampleRequired!==true || w.status!=="reached" || !["replayed","other-execution"].includes(e?.status) ||
      e.proof?.holds!==true || !Array.isArray(e.proof.atoms) || !e.proof.atoms.length || !/^[0-9a-f]{64}$/.test(e.digest) ||
      (w.sourceCheck?.digest && w.sourceCheck.digest!==e.digest)) return false;
  const { trace, state, views, sent, pending, result } = e.observed;
  if (!trace.length || trace.at(-1).state!==state || trace[0].event!=="init") return false;
  // Replays can follow the same arrival. Only external steps and
  // initialization have input. Every recorded input must be accounted for.
  if (!same(e.inputs,trace.filter(t=>t.input).map(t=>({atMs:t.atMs,...t.input})))) return false;
  const timers = new Set(), settled = new Set();
  for (const [i,t] of trace.entries()) {
    if (!Number.isSafeInteger(t.atMs) || t.atMs<(trace[i-1]?.atMs ?? 0)) return false;
    if (i===0) { if (!t.input?.init) return false; continue; }
    if (t.phase==="Replay") { if (t.input) return false; continue; }
    const a = t.input.event;
    if (a.kind!==t.event) return false;
    if (a.timerId!==undefined) {
      if (timers.has(a.timerId) || !Number.isSafeInteger(a.timerId) || a.timerId<1 ||
          !Number.isSafeInteger(a.payload.at) || a.payload.at>t.atMs) return false;
      timers.add(a.timerId);
    }
    if (a.attemptId!==undefined) {
      const row = e.rows.find(r=>r.id===a.attemptId);
      if (settled.has(row) || row?.status!=="Settled" || row.generation!==a.claimGen ||
          row.kind!==a.kind.split("::")[0]) return false;
      settled.add(row);
      if (a.kind.endsWith("::UncertainCrash") && !e.reboots?.some(b=>
        b.attemptId===a.attemptId && b.kind===row.kind && b.atMs===t.atMs)) return false;
    }
  }
  if (new Set(e.rows.map(r=>r.id)).size!==e.rows.length ||
      e.rows.some(r=>!["Settled","Pending","Dispatched","Cancelled"].includes(r.status) ||
        r.status==="Settled" && !settled.has(r)) ||
      !same(sent,e.rows.map(r=>r.kind)) ||
      !same(pending,e.rows.filter(r=>["Pending","Dispatched"].includes(r.status)).map(r=>r.kind))) return false;

  // The full predicate may also hold on another path. Compare to the
  // projected TLC trace only for a claimed match.
  if (e.status==="other-execution") return true;
  if (w.trace.length!==trace.length || w.trace.some((m,i)=>m.event!==trace[i].event || m.state!==trace[i].state)) return false;
  const end = w.trace.at(-1);
  if (end.viewVariant && result!==state+"."+end.viewVariant) return false;
  for (const [path,answer] of Object.entries(end.views ?? {})) {
    const value = path.split(".").reduce((v,k)=>v?.[k.replace(/_+(.)/g,(_,c)=>c.toUpperCase())],views);
    if (!same(value,answer)) return false;
  }
  return true;
}

export function committedExamples(policy,report) {
  try {
    return Object.keys(policy.paths).every(name=>{
      const found = report.witnesses.filter(w=>w.file===policy.file && w.name===name);
      return found.length===1 && coherent(found[0]);
    });
  } catch { return false; }
}

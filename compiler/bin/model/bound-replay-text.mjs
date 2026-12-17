// Prefer a concrete breach to a weaker proof or a bare change of the
// terminal bit. The previous run stops at the first observable difference.
// Any later steps belong to the candidate alone.
import { elapsedLines } from "./issue-text.mjs";

const fits = line=>line.length<=126;
const natural = n=>Number.isSafeInteger(n) && n>=0;
const sourceLimit = (proof,name,digest)=>proof?.status==="proved" && digest && proof.digest===digest ?
  proof.requests.find(r=>r.operation===name)?.upperBound : undefined;

export function limitReplay(e,when) {
  const run=e.boundReplay;
  if (run?.status!=="sampled" || run.programs?.length!==2) return;
  const [old,next]=run.programs;
  if (!old.digest || !next.digest || (e.currentInduction?.digest && next.digest!==e.currentInduction.digest)) return;
  for (const t of run.trials) {
    const {change:d,operation:name,count,previousLimit:n} = t;
    if (!["changed","exceeded"].includes(t.status) || !natural(n) || !natural(count) ||
        count<=n || t.requests?.length!==count || !t.requests.every(r=>r.kind===name) ||
        !natural(t.trace?.at(-1)?.atMs) || t.status==="changed" && !d) continue;
    const source = t.basis==="source";
    if (source ? sourceLimit(e.previousInduction,name,old.digest)!==n :
        t.basis!=="model" || e.previous?.automatic?.requests.find(r=>r.operation===name)?.maxSends!==n) continue;
    const basis = source ? "Previous code" : "Previous model";
    const line = name+" · "+basis+" allowed at most "+n+" queued. Candidate queued "+count+
      " in SQLite by "+when(t.trace.at(-1).atMs)+".";
    if (!fits(line)) continue;
    const lines = [line];
    let explained;
    if (d?.path==="done" && d.before===true && d.after===false && t.previous.status==="changed" &&
        t.previous.count===d.previousCount && d.previousCount<=n && t.previous.trace.at(-1)?.state===d.previousState &&
        d.sharedInputs>0 && d.atMs===t.previous.trace.at(-1).atMs && natural(d.atMs)) {
      const detail = "After "+d.event+" at "+when(d.atMs)+", the previous run stopped in "+d.previousState+
        ". The candidate entered "+d.currentState+".";
      if (fits(detail)) { lines.push(detail); explained=d; }
    }
    if (!d) lines.push("Candidate replay only. No difference on shared inputs confirmed.");
    const cap = sourceLimit(e.currentInduction,name,next.digest);
    if (natural(cap) && count<=cap)
      lines.push("The new code proves at most "+cap+" queued per fresh run.");
    else if (e.currentCutoffs?.program?.digest===next.digest)
      lines.push(...elapsedLines(e.currentCutoffs,e.currentInduction,true,name));
    if (t.kind==="write") lines.push("These counts include cancelled or expired requests. The recipient's result is unknown.");
    return {lines,explained};
  }
}

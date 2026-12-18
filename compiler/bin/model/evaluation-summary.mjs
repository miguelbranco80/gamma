// Keep the bounded graph, proofs about listed source expressions and
// actual failures separate. An assignment from Z3 alone is inconclusive.
import {hash,same} from "./load.mjs";

const sha=x=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x);
const clean=s=>String(s).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu," ").slice(0,260);
const certified=(p,expected)=>sha(p?.digest) && same(p.expected,expected);
const scope="Listed decision calculations, selected validators and entry timers in fresh instances with validated inputs and safe clocks. "+
  "No promise of complete coverage, progress, views, upgrades or external effects.";

export function evaluationSummary(facts,run) {
  const {digest,proof,guards,assignments,evaluation:e}=facts??{};
  const result=(status,summary,more={})=>({status,summary:clean(summary),digest,scope,...more});
  const unavailable=reason=>result("unavailable","Could not check decision calculations. "+(reason??"Incomplete source evidence."));
  if (facts?.status!=="proved" || !sha(digest) || e?.status!=="analyzed" || !Array.isArray(e.sites))
    return unavailable(facts?.error??e?.error);
  if (!e.sites.length) return result("empty","No decision calculations were listed.");
  const counts={total:e.sites.length,proved:0,excluded:0,afterAdmission:0,outsideStore:0,
    conditional:0,open:0,unsupported:0};
  const seen=new Set();
  const admission=run?.afterAdmission;
  const rows=admission?.checks;
  let first;
  const priority=status=>status==="open"?3:status==="unsupported"?2:1;
  for (const s of e.sites) {
    const key=s.handler+"/"+s.index;
    if (seen.has(key) || !Number.isSafeInteger(s.line) || !Number.isSafeInteger(s.index) ||
        !Number.isSafeInteger(s.handler)) return unavailable("Inconsistent site inventory.");
    seen.add(key);
    if (s.status==="proved" || s.status==="excluded") {counts[s.status]++; continue;}
    if (s.status==="open") {
      if (s.outsideStore==="attempt-id" && /^\d{1,18}$/.test(s.requiresQueued?.atLeast) &&
          BigInt(s.requiresQueued.atLeast)>=BigInt(Number.MAX_SAFE_INTEGER)) {
        counts.outsideStore++;
        continue;
      }
      const i=rows?.findIndex(r=>r.status==="proved" && (r.afterReply || r.afterStart) && same(r.target,s));
      if (i>=0 && run.program?.digest===digest && !run.program.ignoredEnforcements &&
          admission.digest===digest && sha(admission.proof?.digest) &&
          same(admission.proof.expected?.slice(2*i,2*i+2),["sat","unsat"])) {
        counts.afterAdmission++;
        continue;
      }
      counts.open++;
    } else if (["clock-margin","string-margin"].includes(s.status)) counts.conditional++;
    else counts.unsupported++;
    if (!first || priority(s.status)>priority(first.status)) first=s;
  }
  if (run?.status==="failed") {
    const f=run.firstFailure, last=f?.trace?.at(-1);
    if (f?.replayed!==true || run.program?.digest!==digest || run.program.ignoredEnforcements!==0 ||
        !last || f.step+1!==f.trace.length || last.atMs!==f.atMs ||
        f.event!==(last.event?.kind??"init") || !e.sites.some(s=>s.status==="open" && same(s,f.target)))
      return unavailable("Unmatched execution failure.");
    const where=f.from?f.from+" on "+f.event:"init";
    return result("failed","Guarded SQLite reproduced a failure at "+where+" after "+f.step+
      " committed "+(f.step===1?"step":"steps")+" (clock "+f.atMs+" ms). "+f.message,{counts,failure:f});
  }
  if (!certified(proof,["sat","unsat"]) || (counts.total>counts.unsupported &&
      (!certified(e.proof,["unsat"]) || e.proof.requires!==proof.digest ||
        e.proof.inventory!==hash(JSON.stringify(e.sites)))))
    return unavailable("Missing or unrelated certificate.");
  const incomplete=guards?.branches!==guards?.checked || !Number.isSafeInteger(guards?.checked) ||
    (guards.checked>0 && !sha(guards.proof?.digest)) || assignments?.open!==0 ||
    assignments.unlisted!==0 || assignments.checked+assignments.inactive!==assignments.fields ||
    (assignments.fields>0 && !sha(assignments.proof?.digest));
  const labels={proved:"proved",excluded:"excluded",afterAdmission:"after admission",
    outsideStore:"outside SQLite attempt capacity",conditional:"conditional",open:"open",unsupported:"unsupported"};
  const summary=counts.total+" listed decision "+(counts.total===1?"check":"checks")+" · "+
    Object.entries(labels).flatMap(([key,label])=>counts[key]?[counts[key]+" "+label]:[]).join(", ")+".";
  const issue=incomplete?" Incomplete guard or assignment coverage.":"";
  return result(first || incomplete?"incomplete":"proved",summary+issue,
    {counts,first,...incomplete?{incompleteCoverage:true}:{}});
}

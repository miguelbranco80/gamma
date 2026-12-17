// Search exact combinations separately. Preserve the ordinary branch
// table and the all-active search, including their existing budgets.
import {activationCandidates,activationLimits} from "./event-activations.mjs";
import {refusalStamp} from "./event-refusal.mjs";
import {jointAdmission} from "./event-requests.mjs";
import {requireThat} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

export async function inspectActivations(report,plan,program,verified,checks,out,confirm) {
  const jobs=[];
  for (const row of [...report.rows,...(report.singleExits??[])]) {
    if (row.status!=="open" || row.refusal || !plan.callers.includes(row.event)) continue;
    const h=plan.handlers.find(h=>h.from===row.state && h.event===row.event);
    if (!h?.routes.some(r=>r.sends.some(s=>s.when!=="true") ||
      h.routes.length>1 && r.sends.length>1)) continue;
    jobs.push({row,h});
  }
  if (!jobs.length) return;
  const p=await program();
  if (!p.layout.rules?.some(g=>!g.from && !g.reply)) return;
  const stats=report.activationExplored={masks:0,questions:0,decisions:0,stores:0,limits:activationLimits};
  const deadline=performance.now()+activationLimits.ms;
  const full=()=>stats.questions>=activationLimits.questions || performance.now()>deadline ||
    stats.decisions>=report.limits.decisions || stats.stores>=report.limits.stores;
  for (const {row,h} of jobs) {
    if (full()) { stats.truncated=true; break; }
    const found=[],gaps=new Set(row.gaps);
    const note=e=>{
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,140));
    };
    try {
      for (const region of activationCandidates(plan,h,p,stats,full)) {
        if (full()) { stats.truncated=true; break; }
        stats.questions++;
        try {
          const question=jointAdmission(p,plan,h,checks(),region);
          if (question.reason) continue;
          const histories=await confirm(plan,p,verified,h,question.claim,stats,gaps);
          const refusal=histories.refused?.get(region.index);
          requireThat(refusal,"No confirmed refusal for this activation");
          refusal.conflict=question.confirm(refusal,out,"activation-"+stats.questions);
          found.push(refusal);
        } catch (e) { note(e); }
      }
    } catch (e) { note(e); }
    if (gaps.size) row.gaps=[...gaps];
    if (!found.length) continue;
    if (h.routes.length===1) row.status="conflict";
    row.refusal=found[0];
    if (found.length>1) row.additionalRefusals=found.slice(1);
    row.refusalEvidence=refusalStamp(plan.digest,row);
    row.reason="Guards cannot all pass for the indicated active requests on this exit";
  }
}

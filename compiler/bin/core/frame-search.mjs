// Extra runs are additive. First look for the condition in the fixed
// earlier histories. Otherwise search for a whole fresh prefix, using
// the same committed edge question as the proof. Actual evidence is
// collected later at restart, never from the solver assignment.
import { migrateValue } from "../model/migration-value.mjs";
import { record } from "./evidence.mjs";
import { budget,replay } from "./replay.mjs";

function changed(old,current,tag,run) {
  if (!run.reopened || run.result !== "committed" || !run.checkpoints?.length) return false;
  const context = old.machine.extractContext(run.history[0].input.init);
  return run.checkpoints.some(({current:saved})=>{
    if (saved?.state.tag !== tag) return false;
    const {change,error} = migrateValue([old,current],{context,state:saved.state});
    return !!(change || error);
  });
}

export async function seekFrames(old,current,targets,queued) {
  const limits = {...budget,cuts:true};
  let left = 8;
  for (const {model,question,row} of targets) {
    const accept = run=>changed(old.p,current.p,row.tag,run);
    const earlier = [...old.histories,...queued].find(h=>accept(h.run));
    if (earlier) {
      row.search = {existing:earlier.trace};
      continue;
    }
    if (!left) {
      row.search = {gaps:["migration search budget"]};
      continue;
    }
    left--;
    const result = await replay(old.p,model,question,accept,limits);
    const {stats,gaps,query,observed} = result;
    row.search = {limits,stats,gaps,query};
    if (observed) row.search.trace = record(old,old.out,{...result,migration:question.digest});
  }
}

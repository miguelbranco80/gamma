// These extra runs may add evidence but never replace an ordinary
// earlier run. Even a successful search must pass the restart controls.
import { migrateValue } from "../model/migration-value.mjs";
import { record } from "./evidence.mjs";
import { continuation } from "./frame-product.mjs";
import { budget,replay } from "./replay.mjs";

function changed(old,current,tag,run,follow=false) {
  if (!run.reopened || run.result !== "committed" || !run.checkpoints?.length) return false;
  const context = old.machine.extractContext(run.history[0].input.init);
  return run.checkpoints.some(({current:saved},i)=>{
    if (saved?.state.tag !== tag || follow && i+1 === run.checkpoints.length) return false;
    const {change,error} = migrateValue([old,current],{context,state:saved.state});
    return !!(change || !follow && error);
  });
}

async function follow(old,current,target,limits,log) {
  const gaps = new Set();
  try {
    const {model,question,pairs} = continuation(target,current.model,gaps);
    Object.assign(log,{pairs,goals:question.cases.length});
    if (!question.cases.length) return;
    const result = await replay(old.p,model,question,
      run=>changed(old.p,current.p,target.row.tag,run,true),limits);
    log.stats = result.stats;
    for (const gap of result.gaps) gaps.add(gap);
    if (result.observed) return result;
  } catch (e) {
    gaps.add(e.message.slice(0,200));
  } finally {
    if (gaps.size) log.gaps = [...gaps];
  }
}

export async function seekFrames(old,current,targets,queued) {
  const limits = {...budget,cuts:true};
  let left = 8;
  for (const t of targets) {
    const {model,question,row} = t;
    const accept = run=>changed(old.p,current.p,row.tag,run);
    const earlier = [...old.histories,...queued].find(h=>accept(h.run));
    const search = row.search = {limits,...(earlier && {existing:earlier.trace})};
    if (!left) {
      search.gaps = ["migration search budget"];
      continue;
    }
    left--;
    // Prefer a trace carrying on to an observable difference. If it
    // fails, still seek a reachable private change or calculation error.
    let result = await follow(old,current,t,limits,search.continuation={});
    if (!result) {
      if (earlier) continue;
      result = await replay(old.p,model,question,accept,limits);
    }
    const {stats,gaps,query,observed} = result;
    Object.assign(search,{stats,gaps,query});
    if (observed) search.trace = record(old,old.out,{...result,migration:question.digest});
  }
}

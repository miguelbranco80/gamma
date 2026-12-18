// One repeated caller decision before a guarded answer. Keep the ordinary
// prefix search short. Probe lengths of a fixed schedule, never all event
// orders up to the larger depth. Only a committed example supplies evidence.
import { pathProposals, query, rename, solve } from "./source-prefix.mjs";
import { requireThat } from "./load.mjs";

function* schedules(plan,p,short) {
  const ids=new Map(plan.handlers.flatMap(h=>h.routes).map((r,i)=>[r,i]));
  const seen=new Set();
  for (const path of short.toSorted((a,b)=>a.length-b.length)) {
    const reply=path.at(-1),issue=path.at(-2);
    const [operation]=reply.h.event.split("::");
    if (!issue?.r.sends.some(s=>s.operation===operation)) continue;
    for (const h of plan.handlers) {
      if (h.from!==reply.h.from || !p.machine.inputs.events.has(h.event)) continue;
      for (const r of h.routes) {
        if (r.entered || r.to!==h.from || r.sends.length ||
            !Object.entries(r.updates).some(([k,x])=>h.vars[k] && h.vars[k]!==x)) continue;
        const key=path.map(step=>ids.get(step.r)).concat(ids.get(r)).join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        yield {prefix:path.slice(0,-1),repeat:{h,r},reply};
      }
    }
  }
}

function shortlist(plan,options,report,gaps,first) {
  const {limits,explored}=report;
  let script="";
  const trials=[];
  // Consider shorter schedules first across all branches. Each occurrence
  // gets fresh input and clock variables and reads the prior step's writes.
  lengths: for (let n=1;n<=limits.steps;n++) {
    const head=rename(n===1?plan.smt+(plan.startConditions??""):plan.smt,n-1);
    if (script.length+head.length>limits.bytes) { gaps.add("repeat bytes"); break; }
    script+=head;
    if (n<first) continue;
    for (const option of options) {
      const {prefix,repeat,reply}=option;
      const path=[...prefix,...Array(n-prefix.length-1).fill(repeat),reply];
      const {test}=query(path,plan,limits);
      const check="(push 1)\n(assert "+test+")\n(check-sat)\n(pop 1)\n";
      if (script.length+check.length>limits.bytes) { gaps.add("repeat bytes"); break lengths; }
      script+=check;
      trials.push({option,path});
    }
  }
  explored.lengths=trials.length;
  if (!trials.length) return [];
  const answers=solve(script,limits,limits.probeMs).split("\n");
  requireThat(answers.length===trials.length && answers.every(s=>["sat","unsat","unknown"].includes(s)),
    "Incomplete repeated event check");
  if (answers.includes("unknown")) gaps.add("unknown");
  const selected=new Map();
  for (const [i,{option,path}] of trials.entries()) {
    if (answers[i]==="sat" && !selected.has(option)) selected.set(option,path);
    if (selected.size>=limits.paths) break;
  }
  return [...selected.values()];
}

export function* repeatedStays(plan,p,short,admission,gaps,steps) {
  const {limits:base,explored,other}=admission;
  const paths=base.paths-explored.paths-other.explored.paths;
  const assignments=base.assignments-explored.assignments-other.explored.assignments;
  if (!paths || !assignments || steps<=base.steps) return;
  const limits={steps,paths,assignments,schedules:4,probeMs:2000,elapsedMs:base.elapsedMs,bytes:base.bytes};
  const options=[];
  for (const option of schedules(plan,p,short)) {
    if (options.length===limits.schedules) { gaps.add("repeat schedules"); break; }
    options.push(option);
  }
  if (!options.length) return;
  const report=admission.repeated={limits,explored:{schedules:options.length,lengths:0,paths:0,assignments:0}};
  const choices=shortlist(plan,options,report,gaps,base.steps+1);
  if (!choices.length) { gaps.add("no repeated prefix"); return; }
  for (const proposal of pathProposals(plan,choices,report,gaps,limits))
    yield {...proposal,other:true};
}

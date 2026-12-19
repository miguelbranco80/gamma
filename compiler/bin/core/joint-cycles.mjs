// Execute the public decisions of a bounded expansion of a joint
// counterexample. The real pump owns lease and handoff timing. Only
// an actual flush can choose the worker's launch arguments.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { compareCuts } from "./cycles.mjs";
import { rowFilter } from "./finite.mjs";
import { observePair } from "./evidence.mjs";
import { matchLinked } from "./joint-history.mjs";
import { exercise } from "./pair-search.mjs";
import { budget } from "./replay.mjs";
import { decisions,target } from "./routes.mjs";

export function jointPath(task,worker,g,result,count=3) {
  const {trace,loop} = result;
  requireThat(Number.isInteger(count) && count >= 1 && count <= 24 &&
    trace.length*count <= 8192,"Joint replay budget exceeded");
  const paths = [[],[],[]], inputs = [], cuts = [];
  let assigned;
  const action = new Map(g.labels.slice(1).map(a=>[a.name,a]));
  function take(i) {
    const {vertex:v,next:name} = trace[i];
    const dest = trace[i+1]?.vertex ?? trace[loop].vertex;
    const s = g.states[v], t = g.states[dest];
    const e = g.edges[v].find(e=>e.to === dest && e.action === name);
    requireThat(e,"Unknown joint transition");
    requireThat(!e.decline,"Worker publication was refused");
    requireThat(!["Crash","Reopen"].includes(name),"Shared crash during an active scenario");
    if (name === "Next") return;
    const {actor,action:k} = action.get(name);
    requireThat(!["Regress","Alarm","Tick"].includes(k),"Timer or clock change in shared scenario");
    if (!e.row) return;
    if (actor) {
      inputs.push({address:actor,at:paths[0].length,step:paths[actor].length});
      paths[actor].push({action:k === "Start" ? "Init" : k,from:s.tasks[actor-1]-1,to:t.tasks[actor-1]-1});
    } else {
      if (k === "Flush") {
        requireThat(!assigned,"More than one assignment in shared scenario");
        assigned = s.queue;
      }
      const step = g.writer.cells[s.worker].steps.find(a=>a.row === e.row && a.action === k);
      paths[0].push({action:k === "Flush" ? "Init" : k,from:s.worker-1,to:step.to-1});
      if (e.resume) paths[e.task].push({action:"Answer",from:s.tasks[e.task-1]-1,to:t.tasks[e.task-1]-1});
    }
    cuts.push({actor,order:t.queue,assigned:t.assigned,answered:e.resume ? e.task : undefined});
  }
  for (let i=0;i<loop;i++) take(i);
  const prefix = cuts.length;
  for (let n=0;n<count;n++) for (let i=loop;i<trace.length;i++) take(i);
  requireThat(assigned?.length,"No worker assignment in counterexample");
  const period = (cuts.length-prefix)/count;
  requireThat(period || trace.slice(loop).every(s=>s.next === "Next"),"No repeating decision");
  function route(unit,endpoint,address) {
    const guide = decisions(endpoint.g,paths[address]);
    requireThat(guide.length <= budget.steps,"Decision replay budget exceeded");
    requireThat(!guide.some(d=>d.event?.endsWith("::Expired") ||
      d.event?.endsWith("::UncertainCrash") && !d.adapter),"Needs recovery or expiry");
    return {address,guide,filter:rowFilter(unit,endpoint.g.table),target:target(unit.model,guide)};
  }
  const tasks = [1,2].filter(n=>paths[n].length).map(n=>route(task,g.task,n));
  const batch = route(worker,g.writer,0);
  return {tasks,inputs,assigned,batch,cuts,prefix,period,count:period ? count : 0};
}

// Matching some joint path and following this exact sequence of
// decisions are separate questions. Check both before reporting a replay.
export function compareJoint(task,worker,g,plan,run) {
  requireThat(run.reopened && run.addresses?.length === plan.tasks.length,"Incomplete joint run");
  const index = id=>run.addresses[run.callers.findIndex(c=>c.id === id)];
  compareCuts(worker,g.writer.g,plan.batch.guide,run.observed);
  for (const t of plan.tasks) {
    const caller = run.callers[run.addresses.indexOf(t.address)];
    compareCuts(task,g.task.g,t.guide,caller);
  }
  const cuts = run.queue.slice(1,-1);
  requireThat(cuts.length === plan.cuts.length,"Different number of store commits");
  for (const [i,c] of cuts.entries()) {
    const pending = c.tickets.filter(t=>!Object.hasOwn(t,"answer"));
    const facts = {actor:c.actor ?? 0,order:pending.map(t=>index(t.route[0])),assigned:pending.filter(t=>t.batch !== null).length,
      answered:c.phase === "publish" ? index(c.route[0]) : undefined};
    requireThat(same(facts,plan.cuts[i]),"Different actor, ticket order or publication at commit "+(i+1));
  }
}

export async function jointCycles(task,worker,g,results,out) {
  const rows = new Map();
  for (const q of results) {
    if (!q.trace) continue;
    const id = JSON.stringify([q.loop,q.trace.map(s=>[s.vertex,s.next])]);
    if (rows.has(id)) {
      rows.get(id).claims.push(q.key);
      continue;
    }
    const row = {index:rows.size,claims:[q.key],status:"skipped"};
    rows.set(id,row);
    if (row.index >= 8) { row.reason = "Replay budget exceeded"; continue; }
    let plan;
    try { plan = jointPath(task,worker,g,q); }
    catch (e) { row.reason = e.message.slice(0,240); continue; }
    const {prefix,period,count,assigned,batch} = plan;
    Object.assign(row,{prefix,period,count});
    const run = await exercise(task,worker,batch.target,assigned.length,batch,{plan});
    if (out) {
      const text = JSON.stringify(run,null,2)+"\n";
      row.file = "cycle-"+row.index+".json";
      row.digest = hash(text);
      writeFileSync(join(out,row.file),text,{flag:"wx"});
    }
    if (run.gap || !run.reopened) {
      Object.assign(row,{status:"unresolved",reason:run.gap ?? "Missing reopen"});
      continue;
    }
    const trace = "joint/cycle-"+row.index;
    worker.queueRuns?.push({trace,queue:run.queue});
    row.correspondence = matchLinked(task,worker,g,run);
    observePair(task,worker,run,trace);
    row.waiting = run.waiting.length;
    row.published = run.published;
    try {
      compareJoint(task,worker,g,plan,run);
      requireThat(row.correspondence.status === "matched",row.correspondence.reason);
      row.status = period ? "replayed" : "prefix";
    } catch (e) {
      Object.assign(row,{status:"diverged",reason:e.message.slice(0,240)});
    }
  }
  return [...rows.values()];
}

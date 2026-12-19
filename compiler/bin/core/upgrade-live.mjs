// One changing endpoint, a fixed local peer and the ordinary generated
// startup transaction. No application adapters or live databases.
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and } from "../model/induction-logic.mjs";
import { compile,hash,requireThat,same } from "../model/load.mjs";
import { batch } from "./batch.mjs";
import { requests } from "./exchange.mjs";
import { fields } from "./graph.mjs";
import { together } from "./observe.mjs";
import { exercise } from "./pair-search.mjs";
import { paired } from "./paired.mjs";
import { prove } from "./proof.mjs";
import { committed } from "./questions.mjs";
import { continuations } from "./restart.mjs";
import { capture } from "./saved.mjs";
import { prefix,snapshot } from "./tickets.mjs";

async function endpoint(compiler,unit) {
  const {bindings,digest} = await compile(compiler,unit.file);
  requireThat(digest === unit.p.info.digest,"Build changed before service restart");
  return {p:unit.p,graph:unit.input.graph,bindings,role:unit.report.role};
}

function servicePair(previous,changing,peer) {
  const [task,worker] = changing.role === "task" ? [changing,peer] : [peer,changing];
  const entry = task.bindings.gammaEntry, writer = worker.bindings.default;
  requireThat(entry?.writer && entry.model.machine.name === task.p.machine.name &&
    writer?.machine?.name === worker.p.machine.name,"Expected a keyed task service and a worker");
  const externals = Object.create(null);
  for (const [name,op] of [...entry.model.operations,...writer.operations])
    (externals[name] ??= Object.create(null))[op] = ()=>{ throw Error("Unexpected adapter call during startup"); };
  const verify = ()=>true;
  const reader = task === changing ? previous : task.p;
  async function open(db) {
    const service = entry.open({db,writer,externals,verify});
    try {
      const publicReads = new Map();
      for (const {id,machine} of snapshot(db).owners) if (machine === task.p.machine.name) {
        const [scope,key] = JSON.parse(id);
        const ticket = service.for(scope).resume(key);
        publicReads.set(id,Object.fromEntries(Object.keys(reader.readViews).map(k=>[k,ticket.status(k)])));
      }
      return publicReads;
    } finally { await service.close(); }
  }
  function drive(dbPath,now) {
    let expected;
    const runner = paired({task:task.p.machine,worker:worker.p.machine,dbPath,bootId:"resumed",verify,nowMs:()=>now,
      execute(claim) {
        requireThat(expected && same(claim,expected.claim),"Different claim for the saved input");
        const reply = structuredClone(expected.reply);
        expected = undefined;
        if (reply.tag === "TimedOut") now += claim.timeoutMs;
        return reply;
      }});
    async function apply(action) {
      const {id,init,batch,claim} = action;
      if (init) requireThat(runner.callers.create(id,init).accepted,"Rejected later launch");
      else if (!claim) requireThat(batch && runner.flush() === batch,"Different queue assignment");
      else {
        expected = action;
        if (batch) {
          const step = await runner.step(batch);
          if (step.error) throw Error(step.error.message);
          requireThat(step.claims.length === 1 && step.decisions.length === 1,"Expected one worker reaction");
        } else await runner.callers.pump(claim.instanceId);
        requireThat(!expected,"Expected command was never claimed");
      }
      requireThat(now === action.now,"Different clock at replay");
    }
    return {apply,close:runner.close};
  }
  return {previous,task,worker,programs:[task.p,worker.p],open,drive};
}

// Generate a legal caller reaching the queue. Prefer different values
// for different saved scalars so a mistaken field copy can be visible.
// Never strengthen a proof or assume these inputs must exist.
function separate(model) {
  const cases = [];
  let separable = false;
  for (const step of model.steps) for (const c of step.r.sends) if (c.kind === "local") {
    const values = fields(model.graph.states.get(step.r.to));
    const groups = Object.groupBy(Object.keys(values),k=>values[k]);
    const different = Object.entries(groups).flatMap(([type,ks])=>type === "Bool" || ks.length < 2 ? [] :
      ["(distinct "+ks.map(k=>step.post[k]).join(" ")+")"]);
    if (different.length) separable = true;
    cases.push(committed(step,and(different),c.when));
  }
  if (separable) return {id:"distinct saved fields",quantifier:"some",cases};
}

async function sampled(before,after,task,worker,size,target) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-release-"));
  try {
    const {record,cuts} = capture(dir);
    const run = await exercise(task,worker,null,size,undefined,{accepted:true,callerTarget:target,onCommit:record});
    if (!run.reopened || run.published !== size || run.waiting.length || run.steps.some(s=>s.error))
      return {size,status:"open",reason:run.gap ?? "Earlier run did not answer all tickets"};
    const {history,observations,rows} = await continuations(dir,cuts,before,after);
    for (const [i,row] of rows.entries()) {
      const {published,assigned,waiting} = prefix(history[i].image);
      Object.assign(row,{published,assigned:assigned.length,waiting:waiting.length});
    }
    return {size,search:target ? "prefer distinct" : "ordinary",history,observations,rows,
      status:rows.some(r=>r.status === "changed") ? "changed" : rows.every(r=>r.status === "matched") ? "matched" : "open"};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export async function livePair(compiler,old,current,peer,out) {
  const first = await endpoint(compiler,old), second = await endpoint(compiler,current), fixed = await endpoint(compiler,peer);
  const before = servicePair(old.p,first,fixed), after = servicePair(old.p,second,fixed);
  // Both searches belong to the earlier pair. The candidate has no say
  // in which starts, accepted answers or guard predicates are possible.
  const {task,worker} = before;
  task.model = prove(task.graph,requests(task.graph)).model;
  worker.model = prove(worker.graph,together(batch(worker.graph,task.graph),requests(worker.graph))).model;
  const runs = [];
  for (const n of [1,2]) {
    const target = separate(task.model);
    const preferred = await sampled(before,after,task,worker,n,target);
    runs.push(target && !preferred.rows ? await sampled(before,after,task,worker,n) : preferred);
  }
  const bytes = JSON.stringify(runs,null,2)+"\n";
  if (out) writeFileSync(join(out,"restarts.json"),bytes,{flag:"wx"});
  return {file:"restarts.json",digest:hash(bytes),
    scope:"Ordinary service startup, synthetic adapter answers, permissive evidence callback. One earlier run per batch size.",
    samples:runs.map(({history,observations,rows,...r})=>({...r,
    ...(rows && {cuts:rows.map(({after,suffix,status,published,assigned,waiting,error,reopened})=>
      ({after,suffix,status,published,assigned,waiting,error,reopened}))})}))};
}

// These requirements describe observed executions. A missing prefix or
// a failure to reproduce the earlier program never counts as agreement.
export function sampleChecks(restarts) {
  const {samples,reason} = restarts;
  const rows = samples.flatMap(s=>(s.cuts ?? []).map(c=>({...c,size:s.size})));
  function missing(n) {
    const runs = samples.filter(s=>s.size === n);
    if (runs.length !== 1 || !runs[0].cuts?.length) return runs[0]?.reason ?? "Missing run for size "+n;
    const {cuts} = runs[0];
    if (!cuts.some(c=>c.assigned === n) || cuts.at(-1).published !== n ||
      cuts.some((c,i)=>c.after !== i+1 || c.suffix !== cuts.length-i-1))
      return "Incomplete restart coverage for size "+n;
  }
  const half = rows.filter(c=>c.size === 2 && c.published === 1 && c.assigned === 1 && c.suffix);
  function sample(id,selected,missing) {
    const failed = selected.find(c=>c.status === "changed") ??
      selected.find(c=>c.status !== "matched" || !c.reopened);
    const status = failed?.status === "changed" ? "changed" :
      failed || missing || !selected.length ? "open" : "matched";
    const detail = failed ? "batch size "+failed.size+", after input "+failed.after+" · "+
      (failed.error?.reason ?? "Missing reopen") : reason ?? missing;
    return {id:"upgrade/"+id,kind:"sample",status,count:selected.length,
      ...(status !== "matched" && {reason:detail ?? "No matching restart point"})};
  }
  return [sample("continuation",rows,missing(1) ?? missing(2)),sample("partial",half,missing(2))];
}

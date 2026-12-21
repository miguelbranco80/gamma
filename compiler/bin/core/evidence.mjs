// Interpret an execution without using what the solver predicted. Keep
// the symbolic result, a bounded search and a concrete finding distinct.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { compile,hash,requireThat,same } from "../model/load.mjs";
import { locate } from "./failure.mjs";
import { rowFilter } from "./finite.mjs";
import { samplePath } from "./counts.mjs";
import { and } from "../model/induction-logic.mjs";
import { implies,product } from "./graph.mjs";
import { committed } from "./questions.mjs";
import { checkWakes } from "./eligibility.mjs";
import { account } from "./transport.mjs";
import { receipt } from "./generations.mjs";
import { policy } from "./policy.mjs";
import { target } from "./routes.mjs";
import { afterPump,firstPublication,position } from "./history.mjs";
import { issueObservation } from "./observe.mjs";
import { publicationChecks } from "./publication.mjs";
import { exercise } from "./pair-search.mjs";
import { budget,executable,observation,replay } from "./replay.mjs";

function keep(report,out,record,summary) {
  const traces = report.traces ??= [];
  const text = JSON.stringify(record,null,2)+"\n";
  const trace = {index:traces.length,digest:hash(text),...summary};
  if (out) {
    trace.file = "run-"+trace.index+".json";
    writeFileSync(join(out,trace.file),text,{flag:"wx"});
  }
  traces.push(trace);
  return trace.index;
}

export function attach(row,finding) {
  if (!finding) return;
  const result = row.quantifier === "every" ? "refuted" : "reached";
  const symbolic = row.symbolic ??= row.status;
  row.status = symbolic === "excluded" || symbolic === "proved" && result === "refuted" ? "conflict" : result;
  (row.executions ??= []).push(finding);
}

const issue = q=>["repeat","stable","window","before"].includes(q.kind);

function observed(unit,q,r) {
  const {history} = r;
  const last = history.at(-1);
  if (q.kind === "admission") return {stage:"validated arguments"};
  if (q.kind === "commit" && history[0]?.state) return {stage:"initial commit",...position(history,0)};
  if (q.kind === "exit") {
    const i = history.findIndex((h,i)=>i && history[i-1].state === q.from && h.state && h.state !== q.from);
    if (i >= 0) return {stage:"committed departure",...position(history,i)};
  }
  if (q.kind === "enforce" && r.rule?.name === q.label && r.rule.operation === q.operation &&
      r.rule.line === q.line && r.result === "refused" && last.rolledBack)
    return {stage:"veto",rule:q.label,...position(history,history.length-1)};
  if (q.kind === "witness" || q.kind === "invariant") return firstPublication(unit.p,q,r);
  if (issue(q)) {
    const answer = issueObservation(q,r);
    if (answer?.holds === (q.quantifier === "some")) return {...position(history,answer.decision-1),...answer};
  }
}

// A calculation belongs to the participant that evaluated it. Its
// archive can live with the other participant's enclosing transaction.
function diagnose(unit,out,name,attempt,error,ref) {
  const {proof,...info} = locate(unit.model.graph,attempt,name,out);
  if (proof) unit.report.proofs[name] = proof;
  const finding = {...ref,stage:"rollback",error,phase:info.phase};
  for (const row of unit.report.questions) {
    if (row.kind !== "evaluation" || !info.candidates.includes(row.id)) continue;
    if (info.site === row.id) attach(row,{...finding,attribution:"site"});
    else (row.relatedFailures ??= []).push({...finding,attribution:"handler"});
  }
  return {...info,...(proof && {proof:name})};
}

export function record(unit,out,result) {
  const r = afterPump(result.observed);
  const events = r.history.map(h=>h.input.event?.kind ?? "init");
  const counts = {};
  for (const c of r.commands) counts[c.kind] = (counts[c.kind] ?? 0)+1;
  const trace = keep(unit.report,out,result,{kind:"runner",events,counts,state:r.state?.tag,
    result:r.result,error:r.error,rule:r.rule?.name,reopened:r.reopened,reboots:r.reboots.length,
    followUp:result.observed.followUp?.state.tag,migration:result.migration});
  if (unit.histories) unit.histories.push({trace,run:result.observed});
  if (r.result === "failed") {
    const last = r.history.at(-1);
    requireThat(last.rolledBack && r.reopened,"Missing rollback evidence");
    unit.report.traces[trace].failure = diagnose(unit,out,"failure-"+trace,last.attempt,r.error,
      {trace,...position(r.history,r.history.length-1)});
  }
  observeRun(unit,r,{trace});
  return trace;
}

function observeRun(unit,r,ref,publicationsOnly=false) {
  if (r.reopened && r.checkpoints?.length) recordCounts(unit,r,ref);
  for (const [i,q] of unit.qs.entries()) {
    if (publicationsOnly && !issue(q) && !["witness","invariant"].includes(q.kind)) continue;
    const row = unit.report.questions[i];
    if (q.unsupported || q.kind === "evaluation") continue;
    let found;
    try { found = observed(unit,q,r); }
    catch (e) { (row.observationGaps ??= []).push(e.message); continue; }
    if (!found) continue;
    // Preserve the stage and time. Actual payloads belong in the
    // explicitly requested archive rather than the default review.
    const {original,changed,...details} = found;
    attach(row,{...ref,...details});
  }
}

// A veto can follow many committed decisions. The pending reaction
// must never erase a prior publication or produce a new one. Inspect
// each caller separately so two instances never share a command count.
export function observePublications(unit,run,ref) {
  requireThat(run.reopened && run.checkpoints,"Missing publication checkpoints");
  observeRun(unit,afterPump(run),ref,true);
}

export function observePair(task,worker,run,trace) {
  (worker.report.publications ??= []).push(...publicationChecks(run,trace));
  const ref = {trace,owner:"worker"};
  observePublications(worker,run.observed,ref);
  for (const [i,r] of run.callers.entries())
    observePublications(task,r,{...ref,caller:run.addresses?.[i] ?? i+1});
  const step = run.steps.at(-1);
  if (step?.failed) {
    const {owner,attempt,id} = step.failed;
    const i = run.callers.findIndex(c=>c.id === id);
    const unit = owner === "task" ? task : worker;
    const endpoint = owner === "task" ? run.callers[i] : run.observed;
    requireThat(step.rolledBack && endpoint?.reopened && endpoint.transport.id === id &&
      !step.published && !step.refusal,"Missing endpoint rollback evidence");
    const ref = {trace,owner:"worker",...(owner === "task" && {caller:run.addresses?.[i] ?? i+1}),
      decision:endpoint.history.length+1,atMs:attempt.now,from:attempt.state.tag,event:attempt.event.kind};
    const failures = unit.report.pairedFailures ??= [];
    const info = diagnose(unit,unit.out,"paired-failure-"+failures.length,attempt,step.error,ref);
    failures.push({...ref,...info,error:step.error});
  }
}

export async function bind(compiler,unit) {
  const graph = unit.model?.graph ?? unit.input.graph;
  if (unit.report.role==="calculation") {
    const {bindings,digest} = await compile(compiler,unit.file);
    requireThat(unit.report.functions.every(name=>typeof bindings[name]==="function"),"Missing compiled function");
    unit.report.compiled = digest;
    return;
  }
  unit.p = await executable(compiler,unit.file,graph.plan);
  unit.report.compiled = unit.p.info.digest;
}

const priority = q=>["evaluation","invariant","enforce","witness","before","window","stable","commit","exit","repeat"]
  .indexOf(q.kind);

export async function demonstrate(unit,out,required=new Set()) {
  const {qs,model,p,report} = unit;
  const order = qs.map((q,i)=>({q,row:report.questions[i]})).filter(({q})=>priority(q) >= 0);
  const score = ({q})=>priority(q)-(required.has(q.id) ? 20 : 0);
  order.sort((a,b)=>score(a)-score(b));
  let attempted = 0;
  const failures = new Map();
  for (const {q,row} of order) {
    if (row.status !== "possible") continue;
    if (attempted++ >= 24) { row.search = {gaps:["campaign budget"]}; continue; }
    // Automatic exploration of an inferred regularity gets a smaller
    // budget. An explicit requirement uses the full replay budget.
    const extra = !required.has(q.id) && (issue(q) || q.kind === "exit");
    const isolate = q.point?.node.h.sites.length > 1;
    const limits = extra ? {...budget,steps:10,queries:2} :
      isolate ? {...budget,isolate,queries:budget.queries+1} : budget;
    const found = new Set();
    const accept = (r,query)=>{
      if (r.result !== "failed") return !!observed(unit,q,afterPump(r));
      // A failed prefix can be unrelated to the question. Preserve it
      // for the gate even when search goes on to find a better witness.
      const key = hash(JSON.stringify(r.history));
      if (!failures.has(key)) failures.set(key,{observed:r,query});
      found.add(key);
      if (q.kind === "evaluation") {
        const entry = failures.get(key);
        entry.fault ??= locate(model.graph,r.history.at(-1).attempt);
        return entry.fault.site === q.id;
      }
      return !!observed(unit,q,r);
    };
    const until = r=>{
      if (q.kind === "invariant" || q.kind === "witness")
        return observation(p,q,r)?.holds === (q.quantifier === "some");
      return !!observed(unit,q,r);
    };
    const result = await replay(p,model,q,accept,{...limits,cuts:true,until});
    row.search = {limits,stats:result.stats,gaps:result.gaps,query:result.query};
    for (const key of found) {
      const entry = failures.get(key);
      entry.trace ??= record(unit,out,{observed:entry.observed,query:entry.query});
      (row.search.failures ??= []).push(entry.trace);
    }
    if (result.observed && result.observed.result !== "failed") record(unit,out,result);
  }
}

function pairedObservation(r,step,role) {
  const {proposal,reply,published,resumed,refusal} = step;
  if (r.kind === "enforce" && step.rolledBack && refusal && r.label === refusal.name &&
      r.operation === refusal.operation && r.line === refusal.line) {
    const owner = r.id.startsWith("caller/") ? "task" : role;
    if (owner === refusal.owner) return {stage:"veto",rule:refusal.name};
  }
  if (r.kind === "exit" && !step.rolledBack) {
    if (step.role === role && step.from === r.from && step.state !== r.from) return {stage:"committed departure"};
    if (role === "task" && published && step.wait === r.from && resumed?.tag !== r.from)
      return {stage:"published answer"};
  }
  if (role === "worker") {
    if (r.id === "batch/reply" && proposal) return {stage:"proposal"};
    if (r.id === "batch/subject" && step.original === false) return {stage:"proposal"};
    if (r.id === "batch/cursor" && step.cursor === false) return {stage:"publication",remaining:step.remaining};
    if (r.kind === "copy" && proposal && !same(proposal.value,reply.value))
      return {stage:published ? "publication" : "proposal"};
  } else if (r.kind === "copy" && published && resumed && !same(resumed.value,proposal.value) &&
    !same(resumed.value?.value,proposal.value)) return {stage:"publication"};
}

export async function demonstratePair(task,worker,out,required=new Set()) {
  const targets = worker.qs.filter((q,i)=>worker.report.questions[i].status === "possible" &&
    q.quantifier === "every" && ["enforce","copy","batch"].includes(q.kind));
  // First establish assignment and try to complete the batch. Then
  // try open comparisons on one head. A changed field can demonstrate
  // repetition too, so try those comparisons before plain repetition.
  const extra = worker.qs.filter((q,i)=>q.scope === "ticket" && worker.report.questions[i].status === "possible");
  const rank = q=>Number(q.kind === "repeat")-2*Number(required.has(q.id));
  extra.sort((a,b)=>rank(a)-rank(b));
  const calculations = worker.qs.filter((q,i)=>q.kind === "evaluation" &&
    worker.report.questions[i].status === "possible").sort((a,b)=>rank(a)-rank(b));
  let finished = false, trials = 0;
  for (const q of [undefined,...targets.slice(0,6),null,...calculations.slice(0,6),...extra]) {
    const accepted = q === null;
    if (accepted && finished) continue;
    if (q && worker.report.questions.find(r=>r.id === q.id).status !== "possible") continue;
    if (q?.scope === "ticket" && trials++ >= 6) break;
    const run = await exercise(task,worker,q,2,undefined,{accepted:accepted || q?.scope === "ticket"});
    const trace = keep(worker.report,out,run,{kind:"pair",scope:run.scope,target:accepted ? "permitted path" : q?.id,
      events:run.steps.map(s=>s.event),published:run.published,waiting:run.waiting?.length,
      error:run.steps.at(-1)?.error,refused:run.steps.at(-1)?.refusal?.name,reopened:run.reopened,gap:run.gap,
      failed:run.steps.at(-1)?.failed?.owner});
    if (!run.reopened) continue;
    observePair(task,worker,run,trace);
    worker.queueRuns?.push({trace,queue:run.queue});
    worker.jointRuns?.push({trace,run});
    finished ||= run.published === run.size;
    if (worker.histories) worker.histories.push({trace,run:run.observed});
    if (task.histories) for (const [i,caller] of run.callers.entries())
      task.histories.push({trace:trace+"/caller-"+(i+1),run:caller});
    for (const unit of [worker,task]) {
      const {role,questions} = unit.report;
      for (const row of questions) {
        const ref = {trace,owner:"worker"};
        if (row.id === "launch" || row.id === "start") attach(row,{...ref,stage:"assigned batch"});
        if (row.unsupported && row.kind !== "enforce") continue;
        for (const step of run.steps) {
          const finding = pairedObservation(row,step,role);
          if (finding) { attach(row,{...ref,...finding}); break; }
        }
      }
    }
  }
}

// Keep the largest sample per operation, never a sum across histories
// or across two callers. A run for another question can be the best
// example, including a replay after the final table has been checked.
function recordCounts(unit,run,ref) {
  const end = run.checkpoints.at(-1);
  const trace = ref.caller ? ref.trace+"/caller-"+ref.caller : ref.trace;
  const {max,samples} = unit.countEvidence ??= {first:trace,max:new Map(),samples:[]};
  requireThat(run.transport,"Missing reopened worker observations");
  samples.push({trace,run,operations:account(run,unit.p.layout)});
  (unit.report.outbox ??= []).push(receipt(trace,run));
  (unit.report.wakes ??= []).push(checkWakes(trace,run));
  const totals = new Map();
  const add = key=>totals.set(key,(totals.get(key) ?? 0)+1);
  end.commands.forEach(c=>add("send/"+c.kind));
  if (unit.report.role === "task") end.local.forEach(c=>add("post/"+c.operation));
  for (const [key,count] of totals)
    if ((max.get(key)?.count ?? 0) < count) max.set(key,{trace,count});
}

export function compareCounts(unit,rows) {
  if (!unit.countEvidence) return;
  const {first,max,samples} = unit.countEvidence;
  const keys = new Set();
  for (const r of rows) {
    const key = r.kind+"/"+r.operation;
    keys.add(key);
    r.observed = max.get(key) ?? {trace:first,count:0};
    if (r.kind === "send") {
      r.worker = {};
      for (const field of ["claims","settlements","calls"]) {
        let best = {count:0,trace:first};
        for (const {trace,operations} of samples) {
          const n = operations.find(o=>o.operation === r.operation)?.[field] ?? 0;
          if (n > best.count) best = {count:n,trace};
        }
        r.worker[field] = best;
        const read = unit.p.layout.operations[r.operation]?.mode === "read";
        if (!read || field === "settlements") requireThat(r.limit === undefined || best.count <= r.limit,
          "Worker exceeded the projected "+field+" bound for "+r.operation);
      }
    }
    requireThat(r.limit === undefined || r.observed.count <= r.limit,"SQLite exceeded projected bound for "+r.operation);
  }
  for (const key of max.keys()) requireThat(keys.has(key),"Missing projected operation "+key);
}

// A maximum in the projection is an upper bound. A search miss leaves
// the lower and upper bounds separate.
export async function measure(unit,table,rows,goals=[]) {
  function keepTrial(r,result,info) {
    const {stats,gaps,query} = result;
    const trial = {...info,stats,gaps,query};
    (r.trials ??= []).push(trial);
    if (result.observed) {
      record(unit,unit.out,result);
      trial.trace = unit.histories.at(-1).trace;
      compareCounts(unit,rows);
    }
  }
  compareCounts(unit,rows);
  if (unit.report.role !== "standalone") return;
  const filter = rowFilter(unit,table);
  let trials = 0;
  const finiteFirst = r=>Number(r.status === "cycle");
  for (const r of rows.toSorted((a,b)=>finiteFirst(a)-finiteFirst(b))) {
    if (r.status === "bounded" && (!r.limit || r.observed?.count === r.limit)) continue;
    const {rows:path,count} = samplePath(r,budget.steps);
    if (!count || path.length > budget.steps || trials++ >= 8) {
      r.gap = "count replay budget";
      continue;
    }
    const guide = path.map(row=>({row,edge:table.moves[row-1].edge}));
    const result = await replay(unit.p,unit.model,target(unit.model,guide),()=>true,{...budget,guide,filter,cuts:true});
    keepTrial(r,result,{kind:"path",count});
    if (r.status === "bounded" && r.observed?.count !== r.limit)
      keepTrial(r,await reachCount(unit,r),{kind:"total"});
  }
  // Try a completed reply even when a launch or final send already
  // reached the issue ceiling. Requested questions have first choice
  // of the search budget, and any one sample can discharge both.
  const aims = rows.filter(b=>b.kind === "send" && b.status === "bounded" && b.limit)
    .flatMap(row=>["settlements","calls"].map(counter=>({row,counter})));
  const explicit = ({row,counter})=>goals.some(g=>g.operation === row.operation &&
    g.counter === counter && g.peak === row.limit);
  const deadlines = unit.model.steps.some(s=>s.r.sends.some(x=>x.safeUntil));
  let attempts = 0;
  for (const aim of aims.sort((a,b)=>Number(explicit(b))-Number(explicit(a)))) {
    const {row:r,counter} = aim;
    if (r.worker?.[counter]?.count === r.limit) continue;
    if (counter === "calls" && unit.p.layout.operations[r.operation].mode === "read") continue;
    if (!explicit(aim) && attempts++ >= 8) {
      (r.trials ??= []).push({kind:counter,reason:"worker replay budget"});
      continue;
    }
    const profiles = [];
    if (deadlines) profiles.push({prefer:"fresh issues",through:beforeDeadline});
    if (counter === "settlements" && unit.model.steps.some(s=>s.h.event === r.operation+"::Expired"))
      profiles.push({prefer:"expiry",expiry:true});
    for (const profile of [...profiles,{}]) {
      keepTrial(r,await reachWorker(unit,r,counter,profile),{kind:counter,prefer:profile.prefer});
      if (r.worker?.[counter]?.count === r.limit) break;
    }
  }
}

// One optimal abstract path can be impossible while another reaches
// exactly that cost. Ask the existing history observer to find any such
// path. This new target never participates in computing the upper bound.
function reachCount({p,model:{graph}},{operation,limit}) {
  const monitor = policy(graph,[{kind:"witness",name:"count",term:["sent",operation,"==",limit]}]);
  const model = product(graph,monitor);
  const [q] = monitor.questions(model);
  requireThat(!q.unsupported,"Unsupported count observer");
  q.cases = q.cases.filter(c=>c.step.r.sends.some(s=>s.operation === operation));
  const matches = run=>run.result === "failed" || run.commands.filter(c=>c.kind === operation).length === limit;
  return replay(p,model,q,matches,{...budget,cuts:true});
}

// A write can reach the adapter only before its cutoff. Use this
// preference during search, never on the verified transition graph.
function beforeDeadline({r,h}) {
  return and(r.sends.filter(s=>s.safeUntil).map(s=>implies(s.when,"(< "+h.vars.now+" "+s.safeUntil+")")));
}

// Reply counts guide search only. An adapter may be called without
// committing a reply, and a recovered write can settle without a call.
// Only the measured worker history can establish attainment.
function reachWorker({p,model:{graph}},{operation,limit},counter,{through,expiry}) {
  const key = "@observed-reply";
  const selected = ({h})=>h.event?.startsWith(operation+"::") &&
    (counter !== "calls" || !h.event.endsWith("::Expired"));
  const model = product(graph,{
    registers:{[key]:{type:"Int",initial:"0"}},
    move:(step,pre)=>({updates:selected(step) ? {[key]:"(+ "+pre[key]+" 1)"} : {}})
  });
  const goal = {id:counter+"/"+operation,quantifier:"some",cases:model.steps.filter(selected)
    .filter(s=>!expiry || s.h.event.endsWith("::Expired"))
    .map(s=>committed(s,"(= "+s.post[key]+" "+limit+")"))};
  const matches = run=>run.result === "failed" ||
    account(afterPump(run),p.layout).find(c=>c.operation === operation)?.[counter] === limit;
  return replay(p,model,goal,matches,{...budget,cuts:true,through});
}

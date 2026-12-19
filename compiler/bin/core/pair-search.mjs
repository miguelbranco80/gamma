// Compose bounded searches through *actual* published queue values. No
// invented queue or forced local return. The external service in these
// runs is synthetic. This cannot attest that the evidence is true.
import { mkdtempSync,rmSync } from "node:fs";
import { backup } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { requireThat,same } from "../model/load.mjs";
import { bindings } from "./bindings.mjs";
import { substitute } from "../model/source-inputs.mjs";
import { and } from "../model/induction-logic.mjs";
import { committed } from "./questions.mjs";
import { savedPrefix } from "./batch.mjs";
import { paired } from "./paired.mjs";
import { search } from "./search.mjs";
import { snapshot } from "./replay.mjs";
import { prefix } from "./tickets.mjs";
import { reaction } from "./queue.mjs";
import { saved } from "./saved.mjs";
import { wakeProbe } from "./eligibility.mjs";
import { checkPublication,PublicationError } from "./publication.mjs";
import { callerRecorder } from "./local-history.mjs";
import { workerLog } from "./transport.mjs";

function sample(model,goal,initial,stats,route,through) {
  // This particular scenario drives one request at a time, without
  // inventing timer firings, transport crashes or concurrent requests.
  const allow = h=>!h.event || (h.event.includes("::") &&
    !/::(TimedOut|UncertainCrash|Expired)$/.test(h.event));
  const limits = route ? {steps:24,queries:stats.queries+2,...route} :
    {steps:10,queries:stats.queries+4,shortest:true,allow,through};
  if (!route && goal.point?.node.h.sites.length > 1) {
    limits.isolate = true;
    limits.queries++;
  }
  const result = search(model,goal,limits,stats,initial).next().value;
  requireThat(result,"No bounded synchronous path to " + goal.id);
  return result;
}

const pins = (h,values)=>bindings(h,{start:values,init:values});

function caller(model,p,index,stats,route,target) {
  const goal = route?.target ?? target ?? {id:"queue",quantifier:"some",cases:model.steps.flatMap(s=>
    s.r.sends.filter(c=>c.kind === "local").map(c=>committed(s,"true",c.when)))};
  const id = JSON.stringify(["scope","request-"+index]);
  const key = p.key ? {[p.key]:id} : {};
  const path = sample(model,goal,pins(model.graph.nodes[0].h,key),stats,route);
  const init = {...substitute({},path.steps[0].fields,["start","init"]),...key};
  return {id,init,path,address:index};
}

function outcome(step,claim) {
  requireThat(step?.event?.split("::")[0] === claim.kind,"Different request when replaying local path");
  const tag = step.event.split("::")[1];
  const value = substitute(undefined,{...step.fields,...step.derived},["input"]);
  return {tag,...(value !== undefined && {value})};
}

function refusal(pair,error) {
  if (error?.name !== "ContractError") return;
  const matches = [];
  for (const [owner,p] of Object.entries(pair)) for (const rule of p.layout.rules ?? [])
    if (new ContractError(rule).message === error.message)
      matches.push({owner,name:rule.name,line:rule.line,operation:rule.operation});
  return matches.length === 1 ? matches[0] : undefined;
}

// In a second search after a veto, ask for a full route through the
// supported executable guards. Every answer still goes to SQLite.
function acceptedPath(step) {
  return and(step.observations.flatMap(o=>o.permit ? [o.permit] : []));
}

export async function exercise(task,worker,target,size=2,route,{accepted=false,plan,callerTarget,onCommit}={}) {
  const stats = {queries:0,inconclusive:0};
  const dir = mkdtempSync(join(tmpdir(),"gamma-prefix-"));
  const scope = "synthetic replies and permissive evidence callback";
  const log = {scope,size,stats,steps:[],paths:[],reopened:false};
  let runner;
  try {
    requireThat(size === 1 || size === 2,"Expected one or two callers");
    const callers = plan ? plan.tasks.map(t=>caller(task.model,task.p,t.address,stats,t)) :
      Array.from({length:size},(_,i)=>caller(task.model,task.p,i+1,stats,undefined,callerTarget));
    const byAddress = n=>callers.find(c=>c.address === n);
    const scripts = new Map(), wake = wakeProbe();
    let now = 0;
    const options = {task:task.p.machine,worker:worker.p.machine,dbPath:join(dir,"execution.db"),
      nowMs:()=>now,verify:()=>true,exclusiveRecovery:!!onCommit,
      execute(claim) {
        const script = scripts.get(claim.instanceId);
        requireThat(script && !script.used,"Concurrent sends in sequential scenario");
        script.used = true;
        wake.sample(runner.store,claim.instanceId,"handoff",[claim]);
        script.reply = outcome(script.step,claim);
        if (script.reply.tag === "TimedOut") now += claim.timeoutMs;
        requireThat(Number.isSafeInteger(now),"Unsupported clock sample");
        if (script.file) return backup(runner.store.db,script.file).then(()=>script.reply,
          e=>{ script.captureError = e; return script.reply; });
        return script.reply;
      }
    };
    runner = paired({...options,bootId:"first"});
    log.queue = [{phase:"open",tickets:runner.checkpoint().tickets}];
    const recorder = callerRecorder();
    async function drive({id,init,path,address},i) {
      const step = path.steps[i];
      if (!i) {
        log.paths.push({id,digest:path.digest,init});
        requireThat(runner.callers.create(id,init).accepted,"Rejected caller launch");
        recorder.commit(runner,id,now,{init});
        if (onCommit) await onCommit(runner,{id,init,now});
      } else {
        const from = runner.callers.getState(id).state.tag;
        const script = {step};
        if (step.event.includes("::")) {
          scripts.set(id,script);
          wake.sample(runner.store,id,"before-pump");
          await runner.callers.pump(id);
          requireThat(script.used,"Caller did not reach the adapter");
        } else {
          const payload = substitute(undefined,{...step.fields,...step.derived},["input"]);
          const event = {kind:step.event,...(payload !== undefined && {payload})};
          requireThat(runner.callers.dispatch(id,event).accepted,"Caller input was rejected");
        }
        recorder.commit(runner,id,now);
        if (onCommit) {
          requireThat(script.used,"Committed input needs an adapter for this history");
          await onCommit(runner,{claim:runner.claims.at(-1),reply:script.reply,now});
        }
        log.steps.push({id,role:"task",from,state:step.to,event:step.event,reply:script.reply});
      }
      wake.sample(runner.store,id,"step");
      requireThat(runner.callers.getState(id).state.tag === step.to,"Different caller path");
      if (plan) {
        const tickets = runner.checkpoint().tickets;
        const phase = tickets.length > log.queue.at(-1).tickets.length ? "admit" : "step";
        log.queue.push({phase,actor:address,tickets});
      }
    }
    // Interleave committed caller decisions with worker steps. Local
    // replies are delivered only inside the worker's actual transaction.
    async function inputs(at) {
      for (const d of plan.inputs) if (d.at === at) await drive(byAddress(d.address),d.step);
    }
    if (plan) await inputs(0);
    else for (const c of callers) {
      for (const i of c.path.steps.keys()) await drive(c,i);
      log.queue.push({phase:"admit",tickets:runner.checkpoint().tickets});
    }
    const batch = runner.flush();
    const before = runner.checkpoint();
    if (batch) wake.sample(runner.store,batch,"step");
    log.queue.push({phase:"flush",tickets:before.tickets});
    const assigned = prefix(before).assigned;
    requireThat(batch && assigned.length === size && assigned.every((r,i)=>
      r.route[0] === byAddress(plan ? plan.assigned[i] : i+1).id),
      "Could not start the requested batch");
    log.assigned = assigned;
    const args = {batch,head:assigned[0].subject,tail:size === 1 ? {tag:"None"} : {tag:"Some",value:assigned[1].subject}};
    const {model} = worker;
    const goal = target ?? {id:"finish",quantifier:"some",
      cases:model.steps.filter(s=>model.graph.states.get(s.r.to).terminal).map(s=>committed(s,"true"))};
    if (route) requireThat(route.guide.slice(1).every(s=>s.event.includes("::") &&
      !s.event.endsWith("::Expired") && (!s.event.endsWith("::UncertainCrash") || s.adapter)),
      "Paired replay needs a sequence of handoffs and adapter replies");
    const path = sample(model,goal,pins(model.graph.nodes[0].h,args),stats,route,accepted && acceptedPath);
    const history = [], checkpoints = [];
    function observe(input,image,entered) {
      const cut = snapshot(runner.store,batch);
      const issued = cut.commands.length-(checkpoints.at(-1)?.commands.length ?? 0);
      history.push({input:{atMs:now,...input},state:cut.current.state.tag,issued,entered});
      const {assigned} = prefix(image);
      checkpoints.push({...cut,tickets:assigned.length,headSeq:assigned[0]?.seq ?? null});
    }
    observe({init:args},before,true);
    if (onCommit) await onCommit(runner,{batch,now});
    log.paths.push({id:batch,digest:path.digest});
    if (plan) await inputs(1);
    for (const [i,step] of path.steps.entries()) {
      if (!i) continue;
      const script = {step};
      // Live upgrade probes capture their own sequence of checkpoints.
      if (!onCommit) script.file = join(dir,"claimed-"+i+".db");
      scripts.set(batch,script);
      wake.sample(runner.store,batch,"before-pump");
      const s = await runner.step(batch);
      if (s.error && !s.rolledBack) throw Error(s.error.message);
      const event = s.decisions[0]?.event ?? s.failed?.attempt.event;
      requireThat(script.used && event && s.decisions.length <= 1,"Unobserved worker reaction");
      requireThat(event.kind === step.event && s.claims.length === 1 &&
        s.claims[0].instanceId === batch && s.claims[0].attemptId === event.attemptId &&
        s.claims[0].claimGen === event.claimGen,
        "Different worker reply or generation");
      wake.sample(runner.store,batch,"step");
      if (s.published) wake.sample(runner.store,s.published.route[0],"step");
      log.queue.push(reaction(s));
      if (script.file && s.published) {
        try {
          requireThat(!script.captureError,"Missing publication backup");
          const control = checkPublication({...options,file:script.file,now,
            event:s.decisions[0].event,actual:saved(options.dbPath)});
          (log.controls ??= []).push({cut:log.queue.length-1,...control});
        } catch (e) { throw new PublicationError(e.message,{cause:e}); }
      }
      const proposal = s.decisions[0]?.result.transfers?.[0];
      const resumed = s.nested[0]?.state;
      const record = {id:batch,role:"worker",from:s.before.owners.find(o=>o.id === batch).state.tag,
        event:step.event,reply:script.reply,proposal,wait:s.published?.wait,
        published:s.published?.route,resumed,rolledBack:s.rolledBack,error:s.error,
        refusal:refusal({task:task.p,worker:worker.p},s.error)};
      if (s.failed) {
        const {owner,attempt} = s.failed;
        const ticket = prefix(s.before).assigned[0];
        const id = owner === "worker" ? batch : ticket.route[0];
        const before = s.before.owners.find(o=>o.id === id);
        requireThat(before && same(attempt.state,before.state) && same(attempt.start,before.context) &&
          attempt.now === now,"Different endpoint arguments at rollback");
        if (owner === "task") requireThat(attempt.event.kind === s.before.binding.reply &&
          same(proposal?.subject,ticket.subject) && same(attempt.event.payload,proposal.value),
          "Failed resumption did not receive the offered answer");
        record.failed = {...s.failed,id,delivery:event};
      }
      if (proposal) record.original = same(proposal.subject,prefix(s.before).assigned[0]?.subject);
      const remaining = prefix(s.after).assigned.map(t=>t.subject);
      const state = s.after.owners.find(o=>o.id === batch).state;
      record.state = state.tag;
      record.cursor = savedPrefix(worker.model.graph,state,remaining);
      record.remaining = remaining.length;
      log.steps.push(record);
      if (s.error) break;
      if (s.published) recorder.commit(runner,s.published.route[0],now,{route:s.published.route});
      requireThat(s.decisions[0].result.nextState.tag === step.to,"Different worker path");
      observe({event,adapter:true},s.after,!!s.decisions[0].result.entered);
      if (onCommit) await onCommit(runner,{batch,claim:s.claims[0],reply:script.reply,now});
      if (plan) await inputs(i+1);
    }
    const prior = runner.checkpoint(), transport = runner.transport;
    runner.close();
    runner = undefined;
    runner = paired({...options,bootId:"again",prior});
    const current = runner.checkpoint();
    log.queue.push({phase:"reopen",tickets:current.tickets});
    const {published,waiting} = prefix(current);
    log.callers = recorder.reopen(runner);
    for (const r of log.callers) {
      r.transport = workerLog(runner.store,transport,r.id);
      r.wakes = wake.reopen(runner.store,r.id);
    }
    if (plan) log.addresses = log.callers.map(r=>callers.find(c=>c.id === r.id).address);
    const {tickets,headSeq,...end} = checkpoints.at(-1);
    const final = prefix(current).assigned;
    requireThat(tickets === final.length && headSeq === (final[0]?.seq ?? null),"Different assignment on reopen");
    requireThat(same(snapshot(runner.store,batch),end),"Different batch checkpoint on reopen");
    log.observed = {history,checkpoints,transport:workerLog(runner.store,transport,batch),
      wakes:wake.reopen(runner.store,batch),commands:end.commands,state:end.current.state,
      reopened:true,result:log.steps.some(s=>s.error) ? "failed" : "committed"};
    Object.assign(log,{reopened:true,published,waiting});
  } catch (e) {
    if (e instanceof PublicationError) throw e;
    log.gap = e.message.slice(0,240);
  } finally {
    runner?.close();
    rmSync(dir,{recursive:true,force:true});
  }
  return log;
}

// Compose bounded searches through *actual* published queue values. No
// invented queue or forced local return. The external service in these
// runs is synthetic. This cannot attest that the evidence is true.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { requireThat,same,wireKey } from "../model/load.mjs";
import { substitute } from "../model/source-inputs.mjs";
import { and } from "../model/induction-logic.mjs";
import { committed } from "./questions.mjs";
import { savedPrefix } from "./batch.mjs";
import { paired } from "./paired.mjs";
import { search } from "./search.mjs";
import { snapshot } from "./replay.mjs";
import { prefix } from "./tickets.mjs";
import { reaction } from "./queue.mjs";
import { callerRecorder } from "./local-history.mjs";

function sample(model,goal,bindings,stats,route,through) {
  // This particular scenario drives one request at a time, without
  // inventing timer firings, transport crashes or concurrent requests.
  const allow = h=>!h.event || (h.event.includes("::") &&
    !/::(TimedOut|UncertainCrash|Expired)$/.test(h.event));
  const limits = route ? {steps:24,queries:stats.queries+2,...route} :
    {steps:10,queries:stats.queries+4,shortest:true,allow,through};
  const result = search(model,goal,limits,stats,bindings).next().value;
  requireThat(result,"No bounded synchronous path to " + goal.id);
  return result;
}

// Assign concrete wire values to the same compiler slots used for proof.
// Presence bits are observed. Inactive payloads stay unconstrained.
function pins(h,values) {
  function read(key) {
    let v = values;
    for (const part of key.split(".").slice(1)) {
      if (part === "#isSome") return v?.tag === "Some";
      if (part === "#isOk") return v?.tag === "Ok";
      if (part.startsWith("#is_")) return v?.tag === part.slice(4);
      if (part.startsWith("#")) {
        const tag = part.startsWith("#as_") ? part.slice(4) : part.slice(1);
        if (v?.tag !== tag) return;
        v = v.value;
      } else v = v?.[wireKey(part)];
    }
    return v;
  }
  const pairs = Object.keys(h.vars).filter(k=>/^(start|init)\./.test(k)).map(k=>[k,read(k)]);
  return Object.fromEntries(pairs.filter(([,v])=>v !== undefined));
}

function caller(model,p,index,stats) {
  const goal = {id:"queue",quantifier:"some",cases:model.steps.flatMap(s=>
    s.r.sends.filter(c=>c.kind === "local").map(c=>committed(s,"true",c.when)))};
  const id = JSON.stringify(["scope","request-"+index]);
  const key = p.key ? {[p.key]:id} : {};
  const path = sample(model,goal,pins(model.graph.nodes[0].h,key),stats);
  const init = {...substitute({},path.steps[0].fields,["start","init"]),...key};
  return {id,init,path};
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

export async function exercise(task,worker,target,size=2,route,{accepted=false}={}) {
  const stats = {queries:0,inconclusive:0};
  const tracking = !!route || !!worker.histories;
  const dir = mkdtempSync(join(tmpdir(),"gamma-prefix-"));
  const scope = "synthetic replies and permissive evidence callback";
  const log = {scope,size,stats,steps:[],paths:[],reopened:false};
  let runner;
  try {
    requireThat(size === 1 || size === 2,"Expected one or two callers");
    const callers = Array.from({length:size},(_,i)=>caller(task.model,task.p,i+1,stats));
    const scripts = new Map();
    let now = 0;
    const options = {task:task.p.machine,worker:worker.p.machine,dbPath:join(dir,"execution.db"),
      nowMs:()=>now,verify:()=>true,
      execute(claim) {
        const script = scripts.get(claim.instanceId);
        requireThat(script && !script.used,"Concurrent sends in sequential scenario");
        script.used = true;
        script.reply = outcome(script.step,claim);
        if (script.reply.tag === "TimedOut") now += claim.timeoutMs;
        requireThat(Number.isSafeInteger(now),"Unsupported clock sample");
        return script.reply;
      }
    };
    runner = paired({...options,bootId:"first"});
    log.queue = [{phase:"open",tickets:runner.checkpoint().tickets}];
    const recorder = task.histories && callerRecorder();
    for (const {id,init,path} of callers) {
      log.paths.push({id,digest:path.digest,init});
      requireThat(runner.callers.create(id,init).accepted,"Rejected caller launch");
      recorder?.commit(runner,id,now,{init});
      for (const [i,step] of path.steps.entries()) {
        if (!i) continue;
        const script = {step};
        const from = runner.callers.getState(id).state.tag;
        scripts.set(id,script);
        await runner.callers.pump(id);
        requireThat(script.used && runner.callers.getState(id).state.tag === step.to,"Different caller path");
        recorder?.commit(runner,id,now);
        log.steps.push({id,role:"task",from,state:step.to,event:step.event,reply:script.reply});
      }
      log.queue.push({phase:"admit",tickets:runner.checkpoint().tickets});
    }
    const batch = runner.flush();
    const before = runner.checkpoint();
    log.queue.push({phase:"flush",tickets:before.tickets});
    const assigned = prefix(before).assigned;
    requireThat(batch && assigned.length === size && assigned.every((r,i)=>r.route[0] === callers[i].id),
      "Could not start the requested batch");
    log.assigned = assigned;
    const args = {batch,head:assigned[0].subject,tail:size === 1 ? {tag:"None"} : {tag:"Some",value:assigned[1].subject}};
    const {model} = worker;
    const end = target ?? {id:"finish",quantifier:"some",
      cases:model.steps.filter(s=>model.graph.states.get(s.r.to).terminal).map(s=>committed(s,"true"))};
    if (route) requireThat(route.guide.slice(1).every(s=>s.event.includes("::") &&
      !s.event.endsWith("::Expired") && (!s.event.endsWith("::UncertainCrash") || s.adapter)),
      "Paired replay needs a sequence of handoffs and adapter replies");
    const path = sample(model,end,pins(model.graph.nodes[0].h,args),stats,route,accepted && acceptedPath);
    const history = [], checkpoints = [];
    function observe(input,image,entered) {
      const cut = snapshot(runner.store,batch);
      const issued = cut.commands.length-(checkpoints.at(-1)?.commands.length ?? 0);
      history.push({input:{atMs:now,...input},state:cut.current.state.tag,issued,entered});
      checkpoints.push({...cut,tickets:prefix(image).assigned.length});
    }
    if (tracking) observe({init:args},before,true);
    log.paths.push({id:batch,digest:path.digest});
    for (const [i,step] of path.steps.entries()) {
      if (!i) continue;
      const script = {step};
      scripts.set(batch,script);
      const s = await runner.step(batch);
      if (s.error && !s.rolledBack) throw Error(s.error.message);
      requireThat(script.used && s.decisions.length === 1,"Unobserved worker reaction");
      log.queue.push(reaction(s));
      const proposal = s.decisions[0].result.transfers?.[0];
      const resumed = s.nested[0]?.state;
      const record = {id:batch,role:"worker",from:s.before.owners.find(o=>o.id === batch).state.tag,
        event:step.event,reply:script.reply,proposal,wait:s.published?.wait,
        published:s.published?.route,resumed,rolledBack:s.rolledBack,error:s.error,
        refusal:refusal({task:task.p,worker:worker.p},s.error)};
      if (proposal) record.original = same(proposal.subject,prefix(s.before).assigned[0]?.subject);
      const remaining = prefix(s.after).assigned.map(t=>t.subject);
      const state = s.after.owners.find(o=>o.id === batch).state;
      record.state = state.tag;
      record.cursor = savedPrefix(worker.model.graph,state,remaining);
      record.remaining = remaining.length;
      log.steps.push(record);
      if (s.error) break;
      if (s.published) recorder?.commit(runner,s.published.route[0],now,{route:s.published.route});
      requireThat(s.decisions[0].result.nextState.tag === step.to,"Different worker path");
      if (tracking) {
        const {event} = s.decisions[0];
        requireThat(event.kind === step.event && s.claims.length === 1 &&
          s.claims[0].attemptId === event.attemptId && s.claims[0].claimGen === event.claimGen,
          "Different worker reply or generation");
        observe({event,adapter:true},s.after,!!s.decisions[0].result.entered);
      }
    }
    const prior = runner.checkpoint();
    runner.close();
    runner = undefined;
    runner = paired({...options,bootId:"again",prior});
    const current = runner.checkpoint();
    log.queue.push({phase:"reopen",tickets:current.tickets});
    const {published,waiting} = prefix(current);
    if (recorder) log.callers = recorder.reopen(runner);
    if (tracking) {
      const {tickets,...end} = checkpoints.at(-1);
      requireThat(same(snapshot(runner.store,batch),end),"Different batch checkpoint on reopen");
      log.observed = {history,checkpoints,commands:end.commands,state:end.current.state,
        reopened:true,result:log.steps.some(s=>s.error) ? "failed" : "committed"};
    }
    Object.assign(log,{reopened:true,published,waiting});
  } catch (e) {
    log.gap = e.message.slice(0,240);
  } finally {
    runner?.close();
    rmSync(dir,{recursive:true,force:true});
  }
  return log;
}

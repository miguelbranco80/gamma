// Compose bounded searches through *actual* published queue values. No
// invented queue or forced local return. The external service in these
// runs is synthetic. This cannot attest that the evidence is true.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { requireThat,same,wireKey } from "../model/load.mjs";
import { substitute } from "../model/source-inputs.mjs";
import { committed } from "./questions.mjs";
import { savedPrefix } from "./batch.mjs";
import { paired } from "./paired.mjs";
import { search } from "./search.mjs";
import { prefix } from "./tickets.mjs";

function sample(model,goal,bindings,stats) {
  // This particular scenario drives one request at a time, without
  // inventing timer firings, transport crashes or concurrent requests.
  const allow = h=>!h.event || (h.event.includes("::") &&
    !/::(TimedOut|UncertainCrash|Expired)$/.test(h.event));
  const limits = {steps:10,queries:stats.queries+4,shortest:true,allow};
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

export async function exercise(task,worker,target,size=2) {
  const stats = {queries:0,inconclusive:0};
  const dir = mkdtempSync(join(tmpdir(),"gamma-prefix-"));
  const scope = "synthetic replies and permissive evidence callback";
  const log = {scope,size,stats,steps:[],paths:[],reopened:false};
  let runner;
  try {
    requireThat(size === 1 || size === 2,"Expected one or two callers");
    const callers = Array.from({length:size},(_,i)=>caller(task.model,task.p,i+1,stats));
    const scripts = new Map();
    const options = {task:task.p.machine,worker:worker.p.machine,dbPath:join(dir,"execution.db"),
      nowMs:()=>0,verify:()=>true,
      execute(claim) {
        const script = scripts.get(claim.instanceId);
        requireThat(script && !script.used,"Concurrent sends in sequential scenario");
        script.used = true;
        script.reply = outcome(script.step,claim);
        return script.reply;
      }
    };
    runner = paired({...options,bootId:"first"});
    for (const {id,init,path} of callers) {
      log.paths.push({id,digest:path.digest,init});
      requireThat(runner.callers.create(id,init).accepted,"Rejected caller launch");
      for (const [i,step] of path.steps.entries()) {
        if (!i) continue;
        const script = {step};
        const from = runner.callers.getState(id).state.tag;
        scripts.set(id,script);
        await runner.callers.pump(id);
        requireThat(script.used && runner.callers.getState(id).state.tag === step.to,"Different caller path");
        log.steps.push({id,role:"task",from,state:step.to,event:step.event,reply:script.reply});
      }
    }
    const batch = runner.flush();
    const before = runner.checkpoint();
    const assigned = prefix(before).assigned;
    requireThat(batch && assigned.length === size && assigned.every((r,i)=>r.route[0] === callers[i].id),
      "Could not start the requested batch");
    log.assigned = assigned;
    const args = {batch,head:assigned[0].subject,tail:size === 1 ? {tag:"None"} : {tag:"Some",value:assigned[1].subject}};
    const {model} = worker;
    const end = target ?? {id:"finish",quantifier:"some",
      cases:model.steps.filter(s=>model.graph.states.get(s.r.to).terminal).map(s=>committed(s,"true"))};
    const path = sample(model,end,pins(model.graph.nodes[0].h,args),stats);
    log.paths.push({id:batch,digest:path.digest});
    for (const [i,step] of path.steps.entries()) {
      if (!i) continue;
      const script = {step};
      scripts.set(batch,script);
      const s = await runner.step(batch);
      if (s.error && !s.rolledBack) throw Error(s.error.message);
      requireThat(script.used && s.decisions.length === 1,"Unobserved worker reaction");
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
      requireThat(s.decisions[0].result.nextState.tag === step.to,"Different worker path");
    }
    const prior = runner.checkpoint();
    runner.close();
    runner = undefined;
    runner = paired({...options,bootId:"again",prior});
    const {published,waiting} = prefix(runner.checkpoint());
    Object.assign(log,{reopened:true,published,waiting});
  } catch (e) {
    log.gap = e.message.slice(0,240);
  } finally {
    runner?.close();
    rmSync(dir,{recursive:true,force:true});
  }
  return log;
}

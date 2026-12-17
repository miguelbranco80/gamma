// A solver model proposes a prefix. Only a separate guarded build can
// supply a durable request, a worker claim and the adapter observation.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { admittedReplies } from "./admitted-replies.mjs";
import { guardCoverage } from "./guard-evidence.mjs";
import { guardPlan } from "./guard-provenance.mjs";
import { cells, guardTerms } from "./guard-terms.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals, rename } from "./source-prefix.mjs";

const bounds = {...prefixLimits,startMs:"symbolic",preferSmallStart:true,goals:20,paths:32,
  perGoal:6,assignments:14,decisions:180,replays:10};
const at = (obj,key)=>key.split(".").slice(1).reduce((v,k)=>v?.[wireKey(k)],obj);
const check = (ok,msg)=>{ if (!ok) throw new RequestMismatch(msg); };
const crash = event=>event?.endsWith("::UncertainCrash");
const distinct = inputs=>[...Map.groupBy(inputs,f=>f.type).values()].filter(g=>g.length>1);

// Apply guards to *candidate inputs* only. In particular a literal
// required by a launch rule may never appear in the machine body.
function guarded(compiler,file,source,p) {
  if (!p.info.enforcements) return source;
  const plan = admittedReplies(compiler,file,source,p)?.plan??source;
  const rules = guardPlan(compiler,[file,file]);
  requireThat(hash(rules.before)===source.digest && rules.before===rules.after,"Different guard build");
  guardCoverage([p,p],rules.checks);
  const strings = [...new Set([...plan.strings,...rules.checks.flatMap(c=>c.query?.strings??[])])];
  let n = 0, smt = plan.smt;
  for (const m of smt.matchAll(/\b[xt](\d+)\b/g)) n = Math.max(n,+m[1]+1);
  const handlers = plan.handlers.map(h=>({...h,routes:h.routes.map(r=>{
    const terms = [r.when];
    for (const s of r.sends) {
      const q = rules.checks.find(c=>!c.reply && c.operation===s.operation)?.query;
      if (!q || q.joins?.length || q.queue) continue;
      // Use distinct variables for each occurrence and each prefix step.
      const vars = new Map();
      const local = term=>term.replace(/\b(?:[xt]\d+|oldTyped|oldAccepts|newAccepts)\b/g,k=>{
        if (!vars.has(k)) vars.set(k,(k.startsWith("x")?"x":"t")+n++);
        return vars.get(k);
      });
      const fields = new Map([...cells("context",plan.context,h.vars),...cells("request",s.shape,s.fields)]);
      const part = guardTerms(q,fields,strings,128,local);
      smt += part.header;
      requireThat(smt.length<=bounds.bytes,"Launch guard budget");
      terms.push("(=> "+s.when+" "+part.condition+")");
    }
    return {...r,when:and(terms)};
  })}));
  return {...plan,handlers,strings,smt};
}

function separate(path) {
  const start = path[0].h.vars;
  return and(distinct(path.at(-1).target.inputs).map(group=>
    "(distinct "+group.map(f=>rename(start[f.key],0)).join(" ")+")"));
}

function goals(plan,rows) {
  const targets = [];
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends) {
    const target = rows.find(row=>row.operation===s.operation);
    if (!target) continue;
    const conditions = [r.when,s.when];
    if (s.safeUntil) conditions.push("(< "+h.vars.now+" "+s.safeUntil+")");
    // A retry may diverge only for one exceptional value inside an
    // expression, even when every execution takes the same outer route.
    const changes = target.handlers.flatMap(x=>x.fields).filter(f=>
      h.from!==null && h.vars[f.b] && s.fields[f.a] && h.vars[f.b]!==s.fields[f.a]);
    if (changes.length) {
      const altered = or(changes.map(f=>"(distinct "+s.fields[f.a]+" "+h.vars[f.b]+")"));
      targets.push({h,r:{...r,when:and([...conditions,altered])},target});
    }
    targets.push({h,r:{...r,when:and(conditions)},target});
  }
  // A later issue can witness the first in the same script.
  const retry = x=>Number(x.h.event?.startsWith(x.target.operation+"::"));
  return targets.sort((a,b)=>retry(b)-retry(a));
}

function inputs(p,step,frame,gaps) {
  if (!crash(step.event)) return inputsFor(p,step,frame,gaps);
  if (frame.pending.length!==1) return [];
  const [cmd] = frame.pending;
  if (cmd.readonly || cmd.kind+"::UncertainCrash"!==step.event) return [];
  const {attemptId} = cmd;
  return [{atMs:frame.now,event:{kind:step.event,attemptId,claimGen:1,payload:{attemptId}}}];
}

async function replayLaunch(p,path) {
  const lost = path.some(step=>crash(step.input.event?.kind));
  const dir = lost && mkdtempSync(join(tmpdir(),"gamma-launch-"));
  const witness = {states:[],reboots:[],dbPath:dir ? join(dir,"launch.db") : undefined};
  try {
    return await scriptedRun(p,async run=>{
      const trace = [], expected = [];
      let requests;
      for (const step of path) {
        const {input,frame} = step, before = expected.length;
        const from = trace.length ? run.state().tag : null;
        const delivered = await commitStep(run,step);
        check(same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context),
          "Different stored state or launch context");
        requests = checkCommands(run,expected,step);
        trace.push({from,atMs:input.atMs,...delivered,attempts:requests.slice(before).map(c=>c.attemptId)});
        // Do not forge a delivery of expired work, or skip a timer to
        // get the handoff. An intervening decision invalidates this path.
        if (requests.some(c=>c.status==="Pending") && !frame.timers.some(t=>t.due<=input.atMs) &&
            !frame.pending.some(c=>c.safeUntilMs!=null && c.safeUntilMs<=input.atMs)) {
          requireThat(!(await run.pumpAt(input.atMs)).length,"Decision before launch handoff");
          requests = checkCommands(run,expected,{queued:[]});
        }
      }
      return {trace,requests,claims:run.claims,calls:run.calls,reboots:witness.reboots};
    },{startMs:path[0].input.atMs,witness});
  } finally { if (dir) rmSync(dir,{recursive:true,force:true}); }
}

// Check the field equations against all issued commands, even those
// cancelled before handoff. Only distinguishable delivered examples earn
// space in the summary. Never combine requests from two different runs.
function observeLaunch(result,sample) {
  const {trace,requests,calls,claims} = sample, init = trace[0].init;
  const index = result.traces.length;
  let keep = false;
  for (const row of result.rows) {
    const separate = distinct(row.inputs).every(group=>{
      const values = group.map(f=>at(init,f.key));
      return !values.includes(undefined) && new Set(values).size===group.length;
    });
    const prior = [];
    for (const cmd of requests.filter(c=>c.kind===row.operation)) {
      const {attemptId} = cmd;
      const step = trace.find(t=>t.attempts.includes(attemptId));
      const event = step?.event?.kind??null;
      const local = row.handlers.find(h=>h.from===step?.from && h.event===event)?.fields??[];
      check(step && cmd.readonly===(row.kind==="read"),"Wrong request or handler at launch");
      for (const {a,b} of [...row.stable,...local]) {
        const value = at(init,b);
        check(value!==undefined && value===at(cmd.payload,a),
          "Queued "+row.operation+"."+a.slice(5)+" differs from "+b);
      }
      const sent = calls.filter(c=>c.attemptId===attemptId);
      if (!sent.length) {
        check(cmd.status!=="Dispatched","Missing adapter observation for "+row.operation);
        continue;
      }
      const [call] = sent, claimed = claims.filter(c=>c.attemptId===attemptId);
      const {status,...body} = cmd;
      check(sent.length===1 && claimed.length===1 && ["Dispatched","Settled","Cancelled"].includes(status) &&
        cmd.claimGen===1 && same(claimed[0],{...body,instanceId:"sample"}) &&
        Number.isSafeInteger(call.boot) && call.boot>0 && call.boot<=sample.reboots.length+1 &&
        Number.isSafeInteger(call.atMs) && call.atMs>=step.atMs &&
        (cmd.safeUntilMs==null || call.atMs<cmd.safeUntilMs) &&
        same(call,{...claimed[0],atMs:call.atMs,boot:call.boot}),
        "Adapter handoff differs from queued "+row.operation);
      if (!separate) continue;
      if (row.stable.length && !row.witness) {
        row.witness = {trace:index,attemptId};
        keep = true;
      }
      for (const old of prior) {
        const keys = new Set([...old.local,...local].map(f=>f.a));
        const fields = [...keys].filter(k=>at(cmd.payload,k)!==at(old.cmd.payload,k));
        if (!fields.length || row.change) continue;
        const before = old.cmd.attemptId;
        const reply = step.event?.attemptId===before ? event.split("::")[1] : undefined;
        row.change = {trace:index,before,after:attemptId,event:reply,fields};
        keep = true;
      }
      prior.push({cmd,local});
    }
  }
  if (keep) result.traces.push(sample);
}

export async function launchSamples(compiler,file,source,p,result,gaps) {
  let plan = source;
  try { plan = guarded(compiler,file,source,p); }
  catch (e) { gaps.add(e.message.slice(0,130)); }
  const fresh = await enforcedProgram(compiler,file,p);
  result.program = fresh.info;
  result.bounds = bounds;
  const x = result.explored = {paths:0,satisfiable:0,assignments:0,decisions:0,replays:0};
  const done = row=>(!row.stable.length || row.witness) && (!row.handlers.length || row.change);
  const full = ()=>x.decisions>=bounds.decisions || x.replays>=bounds.replays;
  const tried = new Set();
  async function visit(steps,target,path=[],frame) {
    const step = steps[path.length];
    if ((frame?.state.tag??null)!==step.from) return;
    for (const input of inputs(p,step,frame,gaps)) {
      if (done(target) || full()) return;
      if (!valid(p,input)) continue;
      let next;
      x.decisions++;
      try { next = decision(p,frame,input); }
      catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name); continue;
      }
      if (next.frame?.state.tag!==step.to || next.steps.length!==1 ||
          next.steps[0].deferred || next.steps[0].ignored) continue;
      const prefix = [...path,{input,...next}];
      if (prefix.length<steps.length) { await visit(steps,target,prefix,next.frame); continue; }
      if (!next.queued.flat().some(c=>c.kind===target.operation)) continue;
      const key = JSON.stringify(prefix.map(s=>s.input));
      if (tried.has(key)) continue;
      tried.add(key);
      x.replays++;
      try { observeLaunch(result,await replayLaunch(fresh,prefix)); }
      catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,130));
      }
    }
  }
  for (const {steps,target} of proposals(plan,goals(plan,result.rows),result,gaps,bounds,separate)) {
    if (!done(target)) await visit(steps,target);
    if (result.rows.every(done)) return;
    if (full()) { gaps.add("launch execution budget"); break; }
  }
  if (!result.rows.every(done)) gaps.add("Some field comparisons lack a distinct guarded handoff or changed repeat");
}

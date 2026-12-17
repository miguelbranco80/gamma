// Keep the source proof separate from the execution evidence. Exercise
// each end of every interval, each Boolean and each unconditional reply.
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sameValue } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitReplyStep,directReplyStep,replyPrefixes } from "./reply-prefixes.mjs";
import { and, holds, or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { eventRules } from "./event-replay.mjs";
import { confirmReplay } from "./reply-public-replay.mjs";
import { DeferredCommit } from "./reply-fifo.mjs";
import { certifyShared,certifyTable,membership,tableJobs } from "./reply-table.mjs";
import { agrees,alternatives,launchPair,withKey } from "./reply-text-value.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { callerId,callerSnapshot } from "./reply-table-local.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { matchesCondition } from "./reply-conditions.mjs";
import { rebootInputs,valid } from "./source-inputs.mjs";
import { prefixLimits,proposals,rename } from "./source-prefix.mjs";

const bounds={...prefixLimits,steps:8,paths:36,perGoal:4,goals:18,assignments:26,decisions:260,stores:32,rows:6};
const crash=s=>s.input.event?.kind.endsWith("::UncertainCrash");
const signature=(digest,row)=>hash(JSON.stringify([digest,row.claim,row.proof?.digest,row.samples]));
const sharedSignature=(digest,r)=>hash(JSON.stringify([signature(digest,r),r.trials,r.proof?.file,r.proof?.expected]));
const check=(ok,reason)=>{ if (!ok) throw new RequestMismatch(reason); };
const reading=(p,state,{view,to})=>observed({display:p.views[view](state)},["display",...to].join("."));

function targets({entries},hs,strings) {
  const goals=[];
  for (const {event,cells} of entries) {
    const h=hs.find(r=>r.event===event);
    for (const cell of cells) {
      const values=cell.lo===undefined ? [cell.flag] : new Set([cell.lo,cell.hi]);
      for (const value of values) {
        const goal=cell.lo===undefined ? membership(h,cell,strings) : holds(h.vars,{a:cell.field,op:"==",b:value});
        goals.push({h,goal,target:{event,cell,value}});
      }
    }
  }
  requireThat(goals.length<=bounds.goals,"Too many reply endpoints");
  return goals;
}

// At the last step, compare the actual deciding input, before using the
// example as evidence for a particular row. An outcome in the wrong row
// is a disagreement even if another successful example would fit.
function endpoint(input,{event,cell,value},state,context) {
  if (event!==input.event?.kind) return false;
  if (cell.condition) return matchesCondition(cell.condition,
    {input:input.event.payload,saved:state?.value,start:context,now:input.atMs});
  return !cell.field || observed({input:input.event.payload},cell.field)===value;
}

export async function replayTable(fresh,path,claim,target) {
  const id=callerId(fresh,path);
  const dir=path.some(crash) && mkdtempSync(join(tmpdir(),"gamma-answers-"));
  const witness={states:[],reboots:[],...(dir && {dbPath:join(dir,"run.db")})};
  const received=[], machine=observingInputs(fresh.machine,received);
  try {
    return await scriptedRun({...fresh,machine},async run=>{
      const issued=[], trace=[], alarms=[];
      let prior;
      for (const step of path) {
        const {input,frame}=step;
        prior=trace.length ? run.state() : undefined;
        const from=prior?.tag ?? null;
        const delivered=await commitReplyStep(run,step,received,alarms,check,id);
        check(sameValue(run.state(),frame.state) && sameValue(run.store.getContext(id),frame.context),
          "SQLite stored a different state or launch context");
        checkCommands(run,issued,step,id);
        trace.push({from,atMs:input.atMs,...delivered});
      }
      check(received.length===path.length &&
        sameValue(witness.states,path.map(s=>s.frame.state)) && witness.reboots.length===path.filter(crash).length,
        "Different committed inputs, states or worker replacements");
      const last=trace.at(-1), state=run.state(), shown=reading(fresh,state,claim.field);
      const {cell}=target;
      const context=run.store.getContext(id);
      check(last.from===claim.state && endpoint(last,target,prior,context) && state.tag===cell.state &&
        machine.terminalTags.has(state.tag)===cell.terminal && agrees(cell,last,state,shown,trace[0].init,context),
        "The committed reply or public value disagrees with the decision table");
      if (claim.liveFlag) check(observed({saved:prior.value},claim.liveFlag)===true,
        "Missing proved live flag on the actual matching reply");
      const caller=callerSnapshot(fresh,id,run,path);
      return {trace,reboots:witness.reboots,state:state.tag,shown,...(caller && {caller}),
        ...(claim.closure && {prior,context})};
    },{witness,id});
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

// Prefer prefixes where a dated command could still be handed off.
// The test belongs at issue time. Its reply may arrive after the cutoff.
// A real Expired event needs no handoff and replays through the pump.
export function beforeCutoff(path) {
  const tests=[];
  for (const [i,{h}] of path.entries()) {
    const [operation,reply]=h.event?.split("::") ?? [];
    if (!reply || reply==="Expired") continue;
    const choices=[];
    for (let j=i-1;j>=0;j--) {
      const prior=path[j];
      for (const s of prior.r.sends) if (s.operation===operation && s.safeUntil) {
        const possible=and([s.when,"(< "+prior.h.vars.now+" "+s.safeUntil+")"]);
        choices.push(rename(possible,j));
      }
      if (prior.r.entered) break;
    }
    if (choices.length) tests.push(or(choices));
  }
  return and(tests);
}

async function samples(plan,p,fresh,job,claim,explored) {
  const goals=targets(claim,job.hs,plan.strings), found=new Map(), gaps=new Set();
  const search={explored:{assignments:0}};
  const full=()=>explored.stores>=bounds.stores || explored.decisions>=bounds.decisions;
  async function visit(steps,target,path=[],frame,pair) {
    const [step,...rest]=steps, last=!rest.length;
    if ((frame?.state.tag??null)!==step.from) return;
    const seeds=step.inputs??rebootInputs(p,step,frame,gaps);
    const {cell}=target, launch=cell.text?.source.startsWith("start."), before=pair?.length;
    const vary=(launch ? !path.length : last) && cell.text;
    for (const {input,checks:local} of alternatives(seeds,vary,p.key)) {
      if (found.has(target) || full() || pair?.length!==before) return;
      const checks=pair ?? local;
      if (!valid(p,input) || last && !endpoint(input,target,frame?.state,frame?.context)) continue;
      explored.decisions++;
      const next=directReplyStep(p,frame,input,gaps);
      if (!next) continue;
      if (last && claim.liveFlag) check(observed({saved:frame.state.value},claim.liveFlag)===true,
        "Generated matching reply lacks its live flag");
      const prefix=[...path,next];
      if (!last) {
        if (next.frame.state.tag===step.to) await visit(rest,target,prefix,next.frame,launch ? checks : undefined);
        continue;
      }
      const {state,context}=next.frame;
      check(state.tag===cell.state && agrees(cell,input,state,reading(p,state,claim.field),prefix[0].input.init,context),
        "Generated reply differs from the proposed decision table");
      explored.stores++;
      try {
        const sample=await replayTable(fresh,prefix,claim,target);
        if (launch && checks.length && !launchPair(checks[0],sample,cell.text.source)) continue;
        check(!checks.length || sample.shown!==checks[0].shown,"Changing the copied field did not change the public value");
        checks.push(sample);
        if (checks.length===(cell.text ? 2 : 1)) found.set(target,checks);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  for (const {steps,target} of proposals(plan,goals,search,gaps,bounds,beforeCutoff)) {
    if (!found.has(target)) await visit(steps,target);
    if (!found.has(target) && !full() && p.key && target.cell.returned && target.cell.condition) {
      const actual=rebootInputs(p,steps[0],undefined,gaps)[0]?.init?.[p.key];
      const aligned=withKey(steps,p.key,actual);
      if (aligned) await visit(aligned,target);
    }
    if (found.size===goals.length || full()) break;
  }
  if (found.size<goals.length && !full()) {
    for (const {path,frame,step,target} of replyPrefixes(plan,p,job,goals,found,explored,gaps,bounds)) {
      await visit([step],target,path,frame);
      if (found.size===goals.length || full()) break;
    }
  }
  const open=goals.find(g=>!found.has(g.target));
  requireThat(!open,"Missing guarded replay of "+open?.target.event+" · "+[...gaps].join(", "));
  return goals.flatMap(({target})=>found.get(target));
}

export async function replyTables(compiler,file,digest,projection,out,peer,rules) {
  if (!projection?.viewConstants?.length) return;
  const rows=[], explored={decisions:0,stores:0};
  const report={status:"analyzed",rows,explored,bounds,
    scope:"If a validated matching reply commits in this state and the field is read successfully, the table describes that immediate result.",
    limits:"Checks all projected routes. Intervals do not imply that every value is valid or reachable. Examples use fresh SQLite instances, executable guards and simulated services. Excludes possible deferred handlers after the reply, keyed replies and local peers."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    report.digest=plan.digest;
    requireThat(same(plan.viewConstants,projection.viewConstants) && same(plan.viewCopies,projection.viewCopies) &&
      same(plan.viewText,projection.viewText),
      "Changed source view metadata");
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===plan.digest,"Different executable for reply analysis");
    if (p.machine.local?.role==="task") {
      report.scope="A successful read of the caller snapshot at the direct commit of a matching remote reply, before any further decision.";
      report.limits="Bound SQLite replays use fresh tickets, executable guards and simulated remote services. No keyed replies, deferrals, combined host transactions, local delivery, later ticket status or reachability guarantee.";
    }
    let fresh;
    for (const job of tableJobs(plan,p)) {
      if (rows.length>=bounds.rows) { report.truncated=true; break; }
      const row={status:"open",state:job.state,operation:job.operation,field:job.field};
      rows.push(row);
      try {
        const {claim,script,expected}=certifyTable(plan,p,job);
        fresh??=await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,p),peer);
        check(same(p.machine.source,fresh.machine.source) && same(p.machine.inputs,fresh.machine.inputs) &&
          same(p.machine.terminalTags,fresh.machine.terminalTags),"Changed generated dispatch inventory");
        const checks=await samples(plan,p,fresh,job,claim,explored);
        const proof={digest:hash(script),expected};
        if (out) {
          proof.file="reply-table-"+(rows.length-1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        Object.assign(row,{status:"proved",claim,samples:checks,proof});
        proof.evidence=signature(plan.digest,row);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,185);
        if (!(e instanceof DeferredCommit)) continue;
        // A weaker, fresh-run public statement gets a distinct budget,
        // solver artifact and evidence. Leave the exact table open.
        try {
          const {claim,hs,script,expected}=certifyShared(plan,p,job);
          const stats=report.publicExplored??={decisions:0,stores:0};
          fresh??=await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,p),peer);
          check(same(p.machine.source,fresh.machine.source) && same(p.machine.inputs,fresh.machine.inputs) &&
            same(p.machine.terminalTags,fresh.machine.terminalTags),"Changed generated dispatch inventory");
          const checks=await samples(plan,p,fresh,{...job,hs},claim,stats);
          rules??=await eventRules(compiler,file,plan.digest);
          check(rules?.status!=="disagreement",rules?.error??"Different SQLite caller replay");
          const trials=await confirmReplay(p,fresh,claim,checks,rules,stats,
            (s,event,cell)=>{
              const values=cell.lo===undefined ? [cell.flag] : [cell.lo,cell.hi];
              return values.some(value=>endpoint(s.trace.at(-1),{event,cell,value},s.prior,s.context));
            });
          const proof={digest:hash(script),expected};
          if (out) {
            proof.file="reply-public-"+(rows.length-1)+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          row.public={claim,samples:checks,trials,proof};
          proof.evidence=sharedSignature(plan.digest,row.public);
          report.publicScope="Fresh instances only. A matching commit and successful read give this field even after deferred replay. Each cell.state is the direct exit. possibleStates overapproximates committed tags. Excludes migrations.";
        } catch (failure) {
          if (failure instanceof RequestMismatch) throw failure;
          row.publicGap=failure.message.slice(0,185);
        }
      }
    }
    if (!rows.length) return;
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,200);
    for (const r of rows) r.status="open";
  }
  return report;
}

export function checkedTables(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed") return [];
  // A label and its copied detail can share the same deciding branches.
  // Never display either from a group with stale evidence for the other.
  const rows=report.rows.filter(r=>r.status==="proved");
  const key=r=>JSON.stringify([r.state,r.operation]);
  const valid=r=>r.claim?.state===r.state && r.claim.operation===r.operation && same(r.claim.field,r.field) &&
    r.samples?.length && r.proof?.digest && r.proof.evidence===signature(digest,r) &&
    same(r.proof.expected,[...r.claim.entries.flatMap(e=>e.cells.map(()=>"sat")),"unsat"]);
  const stale=new Set(rows.filter(r=>!valid(r)).map(key));
  return rows.filter(r=>!stale.has(key(r))).map(r=>r.claim);
}

export function checkedPublicTables(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || !report.publicScope) return [];
  const claims=[];
  for (const row of report.rows) {
    if (!row.public) continue;
    const {claim:c,proof,samples,trials}=row.public;
    if (row.status!=="open" || !c?.closure || c.state!==row.state || c.operation!==row.operation ||
        !same(c.field,row.field) || !samples?.length || !Array.isArray(trials) ||
        !proof?.digest || proof.evidence!==sharedSignature(digest,row.public) ||
        !same(proof.expected,[...c.liveFlag?["sat","unsat"]:[],...c.entries.flatMap(e=>e.cells.map(()=>"sat")),"unsat"]))
      return [];
    claims.push(c);
  }
  return claims;
}

// A prefix is a proposal only. Try an already exercised path to this
// state, a source-guided search, then prefixes with real pending work.
// Every target still has to commit on an ordinary build in a fresh store.
import {calculationTerm} from "./event-calculations.mjs";
import {guard} from "./event-rules.mjs";
import {savedExamples} from "./event-witnesses.mjs";
import {eventSamples,eventWords} from "./event-words.mjs";
import {and} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {matchesRemote,recoveryLeaseMs,replayRemote} from "./remote-replay.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {directReplyStep,replyPrefixes} from "./reply-prefixes.mjs";
import {beforeCutoff} from "./reply-table-run.mjs";
import {withKey} from "./reply-text-value.mjs";
import {rebootInputs,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals,rename} from "./source-prefix.mjs";

// Only a missing concrete example justifies searching again under
// checked reply admission. A solver or inventory error must survive.
export class MissingReplyExamples extends Error {}

export const remoteBounds={...prefixLimits,rows:32,steps:24,paths:36,perGoal:6,assignments:20,decisions:1600,stores:96};

// Use the cell ordinal in addition to the route index. Two text choices
// or two calculation cases can share the same source return statement.
export function remoteTargets(claim) {
  return claim.cells.flatMap((c,i)=>{
    const targets=c.calculation?.cases.map((_,part)=>({i,part}))??[];
    const values=c.values.concat(c.requests?.flatMap(q=>q.values)??[]);
    const flags=new Set(values.map(v=>v.value.flag).filter(Boolean));
    for (const flag of flags) for (const value of [true,false]) targets.push({i,flag,value});
    return targets.length?targets:[{i}];
  });
}

function goals(plan,h,claim,targets) {
  return targets.map(target=>{
    const {i,part,flag,value}=target, cell=claim.cells[i];
    const terms=[guard(h,cell,plan.strings)];
    if (part!==undefined) terms.push(calculationTerm(h,cell.calculation.cases[part].rule,plan.strings));
    if (flag) terms.push(value?h.vars[flag]:"(not "+h.vars[flag]+")");
    return {h,goal:and(terms),target:{...target,event:h.event,cell}};
  });
}

// An expiry proposed with a long default window could be preempted by
// an alarm. Try a shorter window. These are hints, never proof premises.
function timing(plan,path) {
  const terms=[beforeCutoff(path)];
  const {h}=path.at(-1);
  if (!h.event.endsWith("::Expired")) return terms[0];
  const timer=plan.entryTimers.find(t=>t.state===h.from);
  if (timer) for (let i=path.length-2;i>=0;i--) {
    const {h:prior,r}=path[i];
    const cmd=r.sends.find(s=>s.operation+"::Expired"===h.event && s.safeUntil);
    if (cmd) terms.push(rename("(< "+cmd.safeUntil+" (+ "+prior.vars.now+" "+timer.delayMs+"))",i));
    if (cmd || r.entered) break;
  }
  return and(terms);
}

export async function remoteExamples(plan,p,fresh,h,claim,search,gaps,replay=replayRemote) {
  const {explored,cache,traces}=search, bounds=remoteBounds;
  const full=()=>explored.decisions>=bounds.decisions || explored.stores>=bounds.stores;
  const operation=h.event.split("::")[0];
  const targets=remoteTargets(claim), found=new Map();
  requireThat(targets.length && targets.length<=bounds.goals,"Too many reply cases");
  const jobs=goals(plan,eventWords(plan,h),claim,targets);
  const done=()=>full() || found.size===jobs.length;
  const pending=frame=>frame?.state.tag===h.from && frame.pending.some(q=>q.kind===operation);
  function candidates(step,frame,last) {
    if (last && h.event.endsWith("::UncertainCrash") && frame.pending.length>1) {
      // Deliberately abandon just one write. The actual worker must
      // recover this generation on a new pump with siblings still live.
      const atMs=frame.now+recoveryLeaseMs;
      if (frame.timers.some(t=>t.due<=atMs)) return [];
      return frame.pending.filter(q=>!q.readonly && q.kind===operation).map(({attemptId})=>
        ({atMs,event:{kind:h.event,attemptId,claimGen:1,payload:{attemptId}}}));
    }
    return step.inputs??eventSamples(plan,step,frame,rebootInputs(p,step,frame,gaps));
  }
  async function visit(steps,path=[],frame) {
    const [step,...rest]=steps;
    if (done() || (frame?.state.tag??null)!==step.from || !rest.length && !pending(frame)) return;
    const seeds=candidates(step,frame,!rest.length);
    for (const input of seeds) {
      if (done()) return;
      if (!valid(p,input) || input.atMs>bounds.elapsedMs) continue;
      // An ordinary pump fires due alarms before claiming queued work.
      // Do not propose a stand-alone expiry after such a firing.
      if (input.event?.kind.endsWith("::Expired") && frame.timers.some(t=>t.due<=input.atMs)) continue;
      const job=!rest.length && jobs.find(({target})=>!found.has(target) &&
        matchesRemote(claim,target,frame.state,frame.context,input));
      if (!rest.length && !job) continue;
      explored.decisions++;
      const next=directReplyStep(p,frame,input,gaps);
      if (!next) continue;
      const more=[...path,next];
      if (rest.length) {
        if (!step.to || next.frame.state.tag===step.to) await visit(rest,more,next.frame);
        continue;
      }
      explored.stores++;
      try {
        const i=jobs.indexOf(job);
        const sample=await replay(fresh,more,claim,targets[i]);
        found.set(job.target,sample);
        // Reuse a successful prefix when another tag answers the same
        // operation. No previous sample is credited to a different tag.
        if (!sample.abandoned) cache.push(more);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  for (const inputs of traces) {
    if (done()) break;
    if (inputs.length>bounds.steps || inputs.at(-1)?.event?.kind!==h.event) continue;
    await visit(inputs.map(({from,...input})=>({from,inputs:[input]})));
  }
  const seen=new Set();
  for (const path of cache.slice()) {
    for (let i=1;i<=path.length && i<bounds.steps && !done();i++) {
      const frame=path[i-1].frame;
      if (!pending(frame) || seen.has(frame)) continue;
      seen.add(frame);
      await visit([{from:h.from,event:h.event,fields:{now:frame.now}}],path.slice(0,i),frame);
    }
    if (done()) break;
  }
  if (!done()) {
    const missing=()=>jobs.filter(x=>!found.has(x.target)), stats={explored:{assignments:0}};
    const restrict=path=>timing(plan,path);
    function* prefixes() {
      yield* proposals(plan,missing(),stats,gaps,bounds,restrict);
      if (!done()) yield* savedExamples(plan,missing(),bounds,explored,gaps,restrict);
    }
    for (const {steps,target} of prefixes()) {
      if (!found.has(target)) await visit(steps);
      if (!done() && !found.has(target) && p.key) {
        const actual=rebootInputs(p,steps[0],undefined,gaps)[0]?.init?.[p.key];
        const aligned=withKey(steps,p.key,actual);
        if (aligned) await visit(aligned);
      }
      if (done()) break;
    }
  }
  if (!done()) {
    const job={state:h.from,operation};
    for (const {path,frame,step} of replyPrefixes(plan,p,job,jobs,found,explored,gaps,bounds)) {
      await visit([step],path,frame);
      if (done()) break;
    }
  }
  if (full()) gaps.add("budget");
  if (found.size!==jobs.length) throw new MissingReplyExamples("Committed examples for "+found.size+" of "+jobs.length+" reply cases");
  return jobs.map(({target})=>found.get(target));
}

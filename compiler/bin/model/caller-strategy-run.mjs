// Search can only supply examples. Every affirmative row needs a
// separate generated build and an ordinary guarded SQLite transaction.
import {ContractError,sameValue} from "../../../runtime/src/index.ts";
import {branchTarget} from "./caller-strategy-branches.mjs";
import {callerInput,earliest} from "./caller-strategy-inputs.mjs";
import {candidates} from "./compare-probe.mjs";
import {actions,starts} from "./decision-model.mjs";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const idle=f=>!f.pending.length && !f.timers.length && !f.waiting && !f.deferred.length;
const bounds={...prefixLimits,arguments:8,payloads:5,replay:0,decisions:768,stores:24};

function audit(db,p,{frame,observation},wait) {
  const envelope=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON instance_id=id WHERE id='sample'").get();
  check(envelope?.machine_name===p.machine.name && !db.isTransaction &&
    sameValue(JSON.parse(envelope.state_json),frame.state) && sameValue(JSON.parse(envelope.context_json),frame.context) &&
    envelope.is_terminal===Number(observation.done),"Caller checkpoint differs in SQLite");
  if (wait) check(!observation.done && idle(frame) &&
    !db.prepare("SELECT 1 FROM outbox WHERE status IN ('Pending','Dispatched')").get() &&
    !db.prepare("SELECT 1 FROM timers WHERE status='Active'").get() &&
    !db.prepare("SELECT 1 FROM deferred_inbox").get(),"Caller did not start at a quiet checkpoint");
}

async function replay(p,fresh,prefix,chain) {
  const path=prefix.slice(), offset=path.length;
  const at=Math.max(path.at(-1).frame.now,earliest(chain.clock,path.at(-1).frame));
  if (at>chain.clock.max) return;
  for (const rule of chain.rules) {
    const {frame}=path.at(-1), {effect}=rule;
    check(idle(frame) && frame.state.tag===rule.state,"Incorrect next caller state");
    const input=callerInput(rule,frame,at);
    let next;
    try { next=decideEarly(p,frame,input); }
    catch (e) {
      if (e instanceof ContractError || fault(e)) throw new RequestMismatch("Proposed caller failed. "+e.message);
      throw e;
    }
    const {timer,requests}=effect;
    check(next?.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred &&
      next.entries[0]===effect.entered && next.frame.state.tag===effect.to &&
      next.observation.done===(effect.kind==="terminal") &&
      same(next.frame.timers,timer?[{name:timer.event,due:at+timer.delayMs}]:[]) &&
      same(next.frame.pending.map(c=>[c.kind,!!c.readonly]),requests.map(r=>[r.operation,r.kind==="read"])),
      "Caller decision disagrees with proposed exit");
    path.push(next);
  }
  let index=0;
  const {commits,requests,calls}=await replayEarly(fresh,path,undefined,{onCommit(db){
    audit(db,fresh,path[index],index>=offset-1 && index<path.length-1);
    index++;
  }});
  const first=commits[offset], previous=commits[offset-1];
  const commands=requests.filter(c=>first.decisions[0].queued.includes(c.attemptId));
  const notifications=commits.flatMap(({input,emits},step)=>
    emits.map(cmd=>({step,event:input.event?.kind??"init",atMs:input.atMs,...cmd})));
  check(index===path.length && commands.every(c=>c.status==="Pending"),"Caller requests were not pending");
  return {before:{state:previous.state,context:prefix.at(-1).frame.context},
    inputs:commits.slice(0,offset+1).map(c=>c.input),after:first.state,
    timers:first.timers.map(t=>({...t})),commands,calls,...notifications.length && {notifications},
    continuation:commits.slice(offset+1).map(({input,state,timers})=>({input,state,timers})),
    pending:requests.filter(c=>c.status==="Pending")};
}

async function search(p,fresh,plan,chains,gaps,branch) {
  const examples=new Map(), explored={assignments:0,decisions:0,stores:0};
  let probes=0;
  const enough=()=>examples.size===chains.size || explored.stores>=bounds.stores;
  function decision(path,input,execute=f=>f()) {
    const prior=path.at(-1)?.frame;
    if (!valid(p,input) || /::(UncertainCrash|Expired)$/.test(input.event?.kind)) return;
    if (input.event?.kind.endsWith("::TimedOut")) {
      // Siblings are handed off in the same pump, even if their timeouts
      // commit in succession. The second timeout can use the same clock.
      const id=input.event.attemptId, active=c=>c.attemptId===id;
      const cmd=prior.pending.find(active);
      let sent=prior.now;
      for (const [i,step] of path.entries()) {
        if (step.input.event?.timerId && step.frame.pending.some(active)) { sent=step.frame.now; break; }
        if (step.input.event?.attemptId && path[i-1].frame.pending.some(active)) { sent=path[i-1].frame.now; break; }
      }
      if (!cmd || !Number.isSafeInteger(sent+cmd.timeoutMs) || sent+cmd.timeoutMs<prior.now) return;
      input={...input,atMs:sent+cmd.timeoutMs};
    }
    try {
      explored.decisions++;
      const step=execute(()=>decideEarly(p,prior,input));
      if (step && !step.observation.done) return [...path,step];
    } catch (e) { if (!fault(e) && !(e instanceof ContractError)) throw e; }
  }
  async function visit(path) {
    const frame=path.at(-1)?.frame, tag=frame?.state.tag;
    if (!chains.has(tag) || examples.has(tag) || !idle(frame) || enough()) return;
    if (branch && (++probes>bounds.stores || !branch.eligible(frame))) return;
    explored.stores++;
    try {
      const sample=await replay(p,fresh,path,chains.get(tag));
      if (sample) examples.set(tag,sample);
    } catch (e) {
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,140));
    }
  }
  // The last step is a placeholder. Rebuild the entire prefix using
  // validated actions and insert our own caller only at an actual wait.
  const targets=[...chains.values()].map(({rules:[rule]})=>({
    h:plan.handlers.find(h=>h.from===rule.state && h.event===rule.event),goal:branch?.goal??"true",target:rule.state
  }));
  for (const {target,steps} of proposals(plan,targets,{explored},gaps,bounds)) {
    if (examples.has(target)) continue;
    let path=[];
    for (const step of steps.slice(0,-1)) {
      let more;
      for (const input of inputsFor(p,step,path.at(-1)?.frame,gaps)) {
        const next=decision(path,input);
        if (next?.at(-1).frame.state.tag===step.to) { more=next; break; }
      }
      if (!more) break;
      path=more;
    }
    if (path.length===steps.length-1) await visit(path);
    if (enough()) break;
  }
  // The projection omits delivery constraints and request guards.
  // Try ordinary concrete samples for any remaining prefixes.
  const seen=new Set(), queue=[[]];
  for (const path of queue) {
    if (enough()) break;
    if (path.length>=bounds.steps) continue;
    const frame=path.at(-1)?.frame;
    const seeds=frame?actions([p],[frame],bounds,gaps):starts([p],bounds);
    for (const {input,execute} of candidates([p],seeds,4)) {
      if (enough() || explored.decisions>=bounds.decisions) return {explored,examples};
      const next=decision(path,input,execute);
      if (!next) continue;
      const {state,pending,timers}=next.at(-1).frame;
      const key=JSON.stringify([state,pending.map(c=>c.kind),timers]);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(next);
      await visit(next);
    }
  }
  return {explored,examples};
}

export async function callerExamples(p,fresh,plan,chains,gaps,region) {
  const simple=new Map([...chains].filter(([,c])=>c.rules[0].effect.kind!=="choice"));
  const {explored,examples}=await search(p,fresh,plan,simple,gaps,region);
  for (const [tag,{rules:[rule]}] of chains) if (!simple.has(tag)) {
    const samples=[];
    for (const option of rule.effect.options) {
      const branch=branchTarget(plan,rule,option);
      const found=await search(p,fresh,branch.plan,new Map([[tag,branch.chain]]),gaps,branch);
      for (const [key,n] of Object.entries(found.explored)) explored[key]=(explored[key]??0)+n;
      if (!found.examples.has(tag)) break;
      samples.push({index:option.index,...found.examples.get(tag)});
    }
    if (samples.length===rule.effect.options.length)
      examples.set(tag,{...samples[0],additional:samples.slice(1)});
  }
  return {explored,examples};
}

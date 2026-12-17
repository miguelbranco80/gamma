// TLC may choose any live slot and any unit tag. A real pump claims a
// group together. Timeouts have deadlines and a restart can settle an
// entire group. Find a schedule, then require actual SQLite evidence.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopped } from "./deadlock-replay.mjs";
import { decision } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { checkCommands } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {states:512,steps:48};
const crash = "UncertainCrash";
const choice = ({slot,reply})=>({slot,reply});

// Start all new calls immediately. Try ordinary answers immediately and
// timeouts exactly on time. Elapsed time is irrelevant to the decisions
// in this fragment. Keep remaining time per slot to schedule the host.
function schedule({nodes,attempts:{idle}},exact) {
  const start = {at:0,left:nodes[0].pending.map(c=>c.timeoutMs),path:[]};
  const key = n=>[n.at,...n.left].join("/");
  const queue = new Map([[key(start),start]]);
  for (const {at,left,path} of queue.values()) {
    const n = nodes[at];
    if (!n.pending.length && !n.done && n.state.tag===idle.tag) return path;
    const priority = e=>Number(!same(choice(e),idle.prefix[path.length]));
    for (const first of n.steps.toSorted((a,b)=>priority(a)-priority(b))) {
      const {slot,reply} = first;
      if (reply===crash && slot!==0) continue;
      const wait = reply==="TimedOut" ? left[slot] : 0;
      if (wait>Math.min(...left) || (reply!==crash && reply!=="TimedOut" && !left[slot])) continue;
      const next = {at,left,path:[...path]};
      // On reboot the store visits abandoned attempts by increasing ID.
      // An entry can cancel the rest. Commands just issued are still
      // pending until the recovery loop ends.
      const count = reply===crash ? left.length : 1;
      for (let i=0;i<count;i++) {
        const step = i ? nodes[next.at].steps.find(e=>!e.slot && e.reply===crash) : first;
        const keep = step.entered ? [] : next.left.filter((_,j)=>j!==step.slot).map(x=>x-wait);
        const added = nodes[step.to].pending.slice(keep.length);
        next.at = step.to;
        next.left = [...keep,...added.map(c=>c.timeoutMs)];
        next.path.push({...step,wait,continued:i>0});
        if (step.entered) break;
      }
      if (exact && !same(next.path.map(choice),idle.prefix.slice(0,next.path.length))) continue;
      if (next.path.length<=bounds.steps && queue.size<bounds.states && !queue.has(key(next)))
        queue.set(key(next),next);
    }
  }
}

// Replay each pump, including all decisions made by one recovery sweep.
// A single reply from that sweep is insufficient evidence of a stop.
async function execute(p,batch,path,witness) {
  const event = (c,reply)=>({kind:c.kind+"::"+reply,attemptId:c.attemptId,claimGen:1,
    ...(reply===crash && {payload:{attemptId:c.attemptId}})});
  const checked = [], settled = new Set();
  return scriptedRun(p,async run=>{
    let frame, now=0;
    const steps = [null,...path];
    for (let i=0;i<steps.length;) {
      const first=steps[i];
      if (frame) {
        await run.claim(frame.pending.map(c=>event(c,first.reply)));
        for (const c of frame.pending)
          requireThat(run.store.ownsClaim(run.calls.find(x=>x.attemptId===c.attemptId)),"Missing live claim");
        now+=first.wait;
      }
      const expected=[], saved=[], queued=[], inputs=[];
      do {
        const a=steps[i++];
        const input=a ? {atMs:now,event:event(frame.pending[a.slot],a.reply)} : {atMs:now,init:batch.init};
        if (a) settled.add(input.event.attemptId);
        const step=decision(p,frame,input);
        const target=batch.nodes[a?.to ?? 0];
        requireThat(step.frame && step.steps.length===1 && same(step.frame.state,target.state) &&
          same(step.frame.pending.map(({attemptId,...c})=>c),target.pending),"Different generated batch step");
        frame=step.frame;
        inputs.push(input);
        expected.push(...step.steps);
        queued.push(...step.queued);
        saved.push(frame.state);
      } while (steps[i]?.continued);
      const result=await run.step(inputs[0]);
      requireThat(same(result.steps,expected) && same(witness.states.slice(-expected.length),saved) &&
        same(run.state(),frame.state),"Different SQLite decisions");
      for (const [j,s] of result.steps.entries()) s.input = inputs[j];
      const rows=checkCommands(run,checked,{queued});
      const live=new Set(frame.pending.map(c=>c.attemptId));
      for (const r of rows) {
        const allowed=live.has(r.attemptId) ? ["Pending","Dispatched"] :
          [settled.has(r.attemptId) ? "Settled" : "Cancelled"];
        requireThat(allowed.includes(r.status),"Different settlement or cancellation");
      }
    }
    const result=await stopped(run,p.machine);
    requireThat(result.final.state===batch.attempts.idle.tag && !result.final.deferred.length &&
      !p.machine.inputs.events.size && !p.machine.inputs.timers.size,"Unexpected input or queue at stop");
    return result;
  },{witness});
}

export async function replayBatchIdle(compiler,file,batch) {
  let dir, status="open";
  try {
    const p=await program(compiler,file);
    requireThat(batch.attempts?.status==="idle" && p.info.digest===batch.attempts.digest &&
      batch.digest===p.info.digest && batch.control?.status==="proved" && batch.control.digest===batch.digest,
      "Missing idle path or changed build");
    const path=schedule(batch,true) ?? schedule(batch,false);
    if (!path) return {status,bounds,reason:"No matching schedule under immediate group dispatch"};
    dir=mkdtempSync(join(tmpdir(),"gamma-queue-stop-"));
    const witness={dbPath:join(dir,"tasks.sqlite"),states:[],reboots:[]};
    status="disagreement";
    const result=await execute(p,batch,path,witness);
    const choices=path.map(choice);
    return {status:"replayed",digest:batch.digest,bounds,...result,choices,reboots:witness.reboots,
      samePath:same(choices,batch.attempts.idle.prefix),
      scope:"One fresh instance with immediate group claims, simulated clocks and replies. Recovery reopens the file using a new boot ID."};
  } catch (e) {
    return {status,reason:e.message.slice(0,220)};
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

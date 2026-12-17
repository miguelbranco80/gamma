// TLC may choose any live slot and any unit tag. A real pump claims a
// group together. Timeouts have deadlines and a restart can settle an
// entire group. Find a schedule, then require actual SQLite evidence.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopped } from "./deadlock-replay.mjs";
import { decision } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { checkCommands, snapshot } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {states:512,steps:48};
const crash = "UncertainCrash";
const choice = ({slot,reply})=>({slot,reply});

// Start all new calls immediately. Try ordinary answers immediately and
// timeouts exactly on time. Elapsed time is irrelevant to the decisions
// in this fragment. Keep remaining time per slot to schedule the host.
function schedule({nodes,attempts},exact,handles) {
  const example = handles?.example;
  const prefix = example ? example.path.map(choice) : attempts.idle.prefix;
  const lost = example?.path[example.atStep].closed;
  const start = {at:0,h:0,left:nodes[0].pending.map(c=>c.timeoutMs),path:[]};
  const key = n=>[n.at,n.h,...n.left].join("/");
  const queue = new Map([[key(start),start]]);
  for (const {at,h,left,path} of queue.values()) {
    const n = nodes[at];
    if (!n.pending.length) {
      if (!handles && !n.done && n.state.tag===attempts.idle.tag) return path;
      if (handles && n.done && n.state.tag===example.terminal &&
        handles.nodes[h].history.some(x=>x.closed===lost && x.answer!==lost)) return path;
    }
    const priority = e=>Number(!same(choice(e),prefix[path.length]));
    for (const first of n.steps.toSorted((a,b)=>priority(a)-priority(b))) {
      const {slot,reply} = first;
      if (reply===crash && slot!==0) continue;
      const wait = reply==="TimedOut" ? left[slot] : 0;
      if (wait>Math.min(...left) || (reply!==crash && reply!=="TimedOut" && !left[slot])) continue;
      const next = {at,h,left,path:[...path]};
      // On reboot the store visits abandoned attempts by increasing ID.
      // An entry can cancel the rest. Commands just issued are still
      // pending until the recovery loop ends.
      const count = reply===crash ? left.length : 1;
      for (let i=0;i<count;i++) {
        const step = i ? nodes[next.at].steps.find(e=>!e.slot && e.reply===crash) : first;
        const keep = step.entered ? [] : next.left.filter((_,j)=>j!==step.slot).map(x=>x-wait);
        const added = nodes[step.to].pending.slice(keep.length);
        if (handles) {
          const e = handles.nodes[next.h].steps.find(e=>e.slot===step.slot && e.reply===step.reply);
          requireThat(e,"Missing handle transfer on the replay path");
          next.h = e.to;
        }
        next.at = step.to;
        next.left = [...keep,...added.map(c=>c.timeoutMs)];
        next.path.push({...step,wait,continued:i>0});
        if (step.entered) break;
      }
      if (exact && !same(next.path.map(choice),prefix.slice(0,next.path.length))) continue;
      if (next.path.length<=bounds.steps && queue.size<bounds.states && !queue.has(key(next)))
        queue.set(key(next),next);
    }
  }
}

// Replay each pump, including all decisions made by one recovery sweep.
// A single reply from that sweep is insufficient evidence of a stop.
async function execute(p,batch,path,witness,{terminal,runner=p}={}) {
  const event = (c,reply)=>({kind:c.kind+"::"+reply,attemptId:c.attemptId,claimGen:1,
    ...(reply===crash && {payload:{attemptId:c.attemptId}})});
  const checked = [], settled = new Set();
  return scriptedRun(runner,async run=>{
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
    if (terminal) {
      const before = snapshot(run), count = run.trace.length;
      requireThat(!frame.pending.length && p.machine.terminalTags.has(terminal) &&
        run.state().tag===terminal && run.wake().kind==="Blocked","Unexpected ending on handle replay");
      await run.finish(true);
      requireThat(same(before,snapshot(run)) && count===run.trace.length,"Late answer changed the terminal state");
      return {trace:run.trace,calls:run.calls,terminal:run.state()};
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

// Test the actual loss of agreement, even if the shortest model sequence
// cannot occur with these timeouts. A different sequence must reach the
// same ending and close the same original handle on another's answer.
export async function replayHandleLoss(batch,g,probe) {
  const prefix = g.example.path.map(choice);
  const path = schedule(batch,true,g) ?? schedule(batch,false,g);
  if (!path) return {status:"open",bounds,reason:"No matching schedule under immediate group dispatch"};
  let atMs = 0;
  for (const s of path) if (!Number.isSafeInteger(atMs+=s.wait))
    return {status:"open",bounds,reason:"Replay exceeds clock range"};
  const dir = mkdtempSync(join(tmpdir(),"gamma-handle-stop-"));
  try {
    const p = {machine:probe.plain,views:{}};
    async function run(label,machine) {
      const witness = {dbPath:join(dir,label+".sqlite"),states:[],reboots:[]};
      const result = await execute(p,batch,path,witness,{terminal:g.example.terminal,runner:{machine}});
      return {...result,reboots:witness.reboots};
    }
    const ordinary = await run("ordinary",probe.plain);
    const observed = await run("observed",probe.machine);
    requireThat(same(ordinary,observed),"The handle observer changed a SQLite replay");
    probe.verify(path,observed.trace);
    const choices = path.map(choice), closed = g.example.path[g.example.atStep].closed;
    let at = 0, mismatch;
    for (const [i,s] of path.entries()) {
      const before = g.nodes[at];
      at = before.steps.find(e=>e.slot===s.slot && e.reply===s.reply).to;
      const after = g.nodes[at];
      if (after.history.length>before.history.length && after.history.at(-1).closed===closed) {
        const source = before.pending[s.slot];
        requireThat(source!==closed && g.lost.includes(closed),"Expected the same lost match");
        mismatch = {atStep:i,source,closed,attemptId:ordinary.trace[i+1].input.event.attemptId};
      }
    }
    requireThat(mismatch,"Missing close on the replayed path");
    return {status:"replayed",digest:g.digest,bounds,choices,samePath:same(choices,prefix),
      ...ordinary,...mismatch,
      scope:"One SQLite schedule replayed with both builds. The private build follows the handle. The clock and service replies are simulated."};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

// One fresh store per combination. Hold every read in the adapter before
// the next caller, including siblings whose replies won't commit.
import { commitStep,decision } from "./guided-replay.mjs";
import { publicResult, same } from "./load.mjs";
import { checkCommands,RequestMismatch,snapshot } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

function check(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

function outcome(p,state,commands) {
  const views = Object.fromEntries(Object.entries(p.views).map(([name,view])=>[name,view(state)]));
  const done = p.machine.terminalTags.has(state.tag);
  const result = publicResult(p.machine, state, views);
  const writes = commands.filter(c=>!c.readonly).map(({kind,payload})=>({kind,payload}));
  return {done,views,...(result && {result}),writes};
}

// A history must still work after changing an earlier answer. The
// decision model accepts a fabricated attempt, so check liveness here.
export function forecast(p,inputs) {
  const steps = [], reads = [], ids = [];
  let frame;
  for (const [index,input] of inputs.entries()) {
    const {event,retired} = input;
    const matches = c=>c.attemptId===event.attemptId && c.kind===event.kind.split("::")[0];
    const active = frame?.pending.some(matches);
    if (retired) {
      if (active || !reads.some(matches)) return;
      steps.push(null);
      continue;
    }
    if (event?.attemptId && !active) return;
    if (event?.timerId && (frame.timers.length!==1 || frame.timers[0].name!==event.kind ||
        frame.timers[0].due!==event.payload.at)) return;
    const step = decision(p,frame,input);
    frame = step.frame;
    if (!frame || step.steps.length!==1 || step.steps[0].ignored || step.steps[0].deferred) return;
    if (index<inputs.length-1 && (p.machine.terminalTags.has(frame.state.tag) ||
        frame.pending.some(c=>!c.readonly) || frame.timers.some(t=>t.due<=frame.now))) return;
    steps.push(step);
    reads.push(...step.queued.flat().filter(c=>c.readonly));
    ids.push(frame.pending.filter(c=>c.readonly).map(c=>c.attemptId));
  }
  return {inputs,steps,frame,schedule:{reads,ids},output:outcome(p,frame.state,steps.at(-1).queued.flat())};
}

export async function replayInfluence(p,{inputs,steps,output}) {
  return scriptedRun(p,async run=>{
    const issued = [], settled = new Set(), ignored = [], trace = [];
    let frame, rows;
    for (const [index,input] of inputs.entries()) {
      if (frame?.pending.length) {
        await run.claim(frame.pending.map(({kind,attemptId})=>({kind,attemptId,claimGen:1})));
        checkCommands(run,issued,{queued:[]});
        for (const c of frame.pending) {
          const call = run.calls.find(a=>a.attemptId===c.attemptId);
          check(call && run.store.ownsClaim(call),"A read was not in flight");
        }
      }
      const attempt = input.event?.attemptId;
      if (input.retired) {
        const call = run.calls.find(c=>c.attemptId===attempt);
        check(call && !run.store.ownsClaim(call) && call.atMs+call.timeoutMs>input.atMs &&
          rows.some(r=>r.attemptId===attempt && r.status==="Cancelled"),"Missing retired on-time claim");
        const saved = snapshot(run), emits = run.emits.length;
        const late = await run.step(input);
        check(!late.steps.length && emits===run.emits.length && same(saved,snapshot(run)),"A retired answer changed SQLite");
        ignored.push(attempt);
        trace.push(input);
        continue;
      }
      const step = steps[index];
      const delivered = await commitStep(run,{input,steps:step.steps},check);
      trace.push({atMs:input.atMs,...delivered});
      if (attempt) settled.add(attempt);
      frame = step.frame;
      rows = checkCommands(run,issued,step);
      const live = new Set(frame.pending.map(c=>c.attemptId));
      check(rows.every(r=>r.status===(settled.has(r.attemptId) ? "Settled" : !live.has(r.attemptId)
        ? "Cancelled" : r.claimGen ? "Dispatched" : "Pending")) &&
        same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context) &&
        run.store.db.prepare("SELECT next_attempt_id AS n FROM envelopes WHERE id='sample'").get().n===frame.next,
        "SQLite disagrees on state, context, attempt counter or retirement");
    }
    const actual = outcome(p,run.state(),rows.filter(r=>!r.readonly));
    check(same(actual,output),"Stored result or write differs from generated decision");
    return {inputs:trace,ignored,output:actual};
  });
}

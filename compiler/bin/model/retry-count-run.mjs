// Replay the proposed launch. Keep only the first input sequence, never
// a pending request, destination state or attempt number from another run.
import { commitStep,decision } from "./guided-replay.mjs";
import { observed } from "./invariant-samples.mjs";
import { requireThat,same } from "./load.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { handoff,retired } from "./write-observer.mjs";

function verify(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

export async function repeatLookup(p,fresh,seed,row) {
  const observedInputs = [], machine = observingInputs(fresh.machine,observedInputs);
  const witness = {states:[],reboots:[],reclaims:[]};
  return scriptedRun({machine},async run=>{
    const trace = [], issued = [], writes = [], reads = [], values = [];
    const queued = ()=>issued.filter(c=>c.kind===row.operation).length;
    let frame;
    async function step(input) {
      const next = decision(p,frame,input);
      requireThat(next.frame && next.steps.length===1 && !next.steps[0].deferred && !next.steps[0].ignored,
        "Expected one handled event");
      const actual = await commitStep(run,{input,...next});
      trace.push({atMs:input.atMs,...actual});
      frame = next.frame;
      checkCommands(run,issued,next);
      verify(row.upperBound==null || queued()<=row.upperBound,"Retry count exceeds the proved request bound");
      verify(same(observedInputs,trace) && same(run.state(),frame.state) &&
        same(run.store.getContext("sample"),frame.context),"Different retry inputs or saved data in SQLite");
    }
    async function claim(expected,calls) {
      requireThat(frame.pending.length===1 && frame.pending[0].kind===expected.kind &&
        !frame.deferred.length && !frame.waiting && !frame.timers.length,
        "Expected one pending operation");
      const [cmd] = frame.pending;
      const sent = await handoff(run,cmd,frame.now,1);
      checkCommands(run,issued,{queued:[]});
      const {attemptId,atMs} = sent.call;
      requireThat(same(sent.call,calls.length ? {...expected,attemptId,atMs} : expected) &&
        (!calls.length || calls.at(-1).attemptId<attemptId),"Different request or dispatch window");
      calls.push(sent.call);
      return async tag=>{
        const at = atMs+(tag==="TimedOut" ? cmd.timeoutMs : 0);
        requireThat(Number.isSafeInteger(at),"Retry clock exhausted");
        await step({atMs:at,event:{kind:cmd.kind+"::"+tag,attemptId,claimGen:1}});
        retired(run,cmd,sent,"Settled");
      };
    }
    for (const input of structuredClone(seed.trace.slice(0,seed.prefix))) await step(input);
    for (let n=1;n<=row.limit+1;n++) {
      requireThat(queued()===n,"Additional requests on the write route");
      const timeout = await claim(seed.write,writes);
      if (n===2) requireThat(same(writes[1],seed.follow),"Different first retry");
      if (n>row.limit) return {trace,writes,reads,values};
      await timeout("TimedOut");
      const state = run.state();
      if (state.tag!==row.state || queued()!==n) return;
      const value = observed({saved:state.value},row.field);
      verify(Number.isSafeInteger(value) && value<=row.maximum && (!row.counts || value===n),
        "Retry field disagrees with the proved saved value");
      values.push(value);
      const answer = await claim(seed.read,reads);
      await answer(seed.answer);
      if (p.machine.terminalTags.has(frame.state.tag)) {
        if (row.counts && n===row.limit) return {trace,writes,reads,values,terminal:frame.state.tag};
        return;
      }
      if (frame.state.tag!==row.wait || frame.pending.length || frame.timers.length!==1) return;
      verify(value<row.limit,"SQLite reached a retry outside the proved guard");
      const [{name:kind,due:at}] = frame.timers;
      if (kind!==seed.next.event.kind || at<frame.now) return;
      await step({atMs:at,event:{kind,timerId:1,payload:{at}}});
      if (n===1) requireThat(same(trace,seed.trace),"Different initial retry history");
    }
  },{startMs:seed.trace[0].atMs,witness});
}

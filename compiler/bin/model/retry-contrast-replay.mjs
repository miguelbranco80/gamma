// Inspect the durable state after each live handoff, including when
// a timer fires and claims the next request in one pump.
import {checkEarly as check} from "./early-input-run.mjs";
import {same} from "./load.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {commitReplyStep} from "./reply-prefixes.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {handoff} from "./write-observer.mjs";

async function runPair(p,{path,i,first,retry}) {
  const inputs=[], machine=observingInputs(p.machine,inputs);
  const witness={states:[]};
  return scriptedRun({...p,machine},async run=>{
    const {store,calls}=run, alarms=[], issued=[], states=[];
    let requests;
    for (const [index,step] of path.entries()) {
      await commitReplyStep(run,step,inputs,alarms,check,"sample");
      const {frame}=step, [cmd]=frame.pending;
      if (cmd) {
        try { await handoff(run,cmd,frame.now,1); }
        catch (e) {throw new RequestMismatch(e.message);}
      }
      const state=run.state();
      const row=store.db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
      check(!store.db.isTransaction && row?.ver===index+1 && row.next_attempt_id===frame.next &&
        same(JSON.parse(row.state_json),state) && same(JSON.parse(row.context_json),frame.context) &&
        same(state,frame.state) && same(witness.states[index],state) && inputs.length===index+1,
        "Different saved state, context or decision at handoff");
      states.push(state);
      requests=checkCommands(run,issued,step);
      check(requests.length===calls.length && requests.every(r=>r.status===(r.attemptId===cmd?.attemptId ?
        "Dispatched":"Settled")),"Different handoff or retirement");
    }
    const pair=calls.filter(c=>c.kind===first.kind), [a,b]=pair;
    check(pair.length===2 && a.attemptId===first.attemptId && b.attemptId===retry.attemptId &&
      a.atMs+a.timeoutMs===inputs[i].atMs && b.atMs===inputs.at(-1).atMs &&
      same(states[i-1],states.at(-1)) && same(states[i-1].value,states[i].value),
      "Different calls, timeout or saved data on retry");
    return {inputs,states:states.slice(i-1),calls,requests,first:a,retry:b};
  },{witness,startMs:path[0].input.atMs});
}

export async function replayRetry(p,{trial,control},explored) {
  explored.stores++;
  const run=await runPair(p,trial);
  explored.stores++;
  const other=await runPair(p,control);
  const start=change(run.inputs[0].init,other.inputs[0].init,true);
  const field=change(run.first.payload,run.retry.payload,true);
  const schedule=r=>r.calls.map(({payload,...call})=>call);
  check(start && field && start.before===field.before && start.after===field.after &&
    same(run.inputs.slice(1),other.inputs.slice(1)) && same(schedule(run),schedule(other)) &&
    same(run.retry,other.retry) && same(other.first.payload,other.retry.payload),
    "Different control input, schedule or repeated request");
  const earlier=!same(run.calls.slice(0,-2),other.calls.slice(0,-2));
  return {start,field,timeout:trial.i,earlier,run,control:other};
}

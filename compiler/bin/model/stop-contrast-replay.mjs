// First verify the early stop and the queueing step against SQLite's ledger.
// Then hold the real adapter call open, once per test-recipient outcome.
import {checkEarly as agree,replayEarly} from "./early-input-run.mjs";
import {methodOf,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {terminal,writeHistory} from "./write-observer.mjs";

export async function replayStop(p,trial,explored) {
  const {prior,trigger,early,last,lost,before,after,ending,command}=trial;
  const options={startMs:prior[0].input.atMs}, caller=early.input;
  const prefix=prior.map(s=>s.input), sent=[...prior,trigger];
  explored.stores++;
  const first=await replayEarly(p,[...prior,early],undefined,options);
  const finish=first.commits.at(-1);
  agree(same(first.commits.map(c=>c.input),[...prefix,caller]) && same(terminal(p,finish.state),ending) &&
    first.requests.every(c=>c.readonly) && first.calls.every(c=>c.readonly) &&
    !finish.inbox.length && !finish.timers.length && finish.attempts.every(a=>["Settled","Cancelled"].includes(a.status)),
    "Early stop changed its answer or left work outstanding");
  explored.stores++;
  const queued=await replayEarly(p,sent,undefined,options);
  const inputs=queued.commits.map(c=>c.input);
  agree(same(inputs,[...prefix,trigger.input]) && queued.requests.filter(c=>!c.readonly).length===1,
    "SQLite changed the shared history or write");
  async function replay(record) {
    explored.stores++;
    let result;
    try {
      result=await writeHistory(p,sent,{lost,last},record);
    } catch (err) {
      // The checked prefix has just committed with one dispatchable
      // request. A conflicting handoff or retirement is a discrepancy.
      if (err.code || err.constructor!==Error) throw err;
      throw new RequestMismatch(err.message);
    }
    const {start,write,history}=result;
    agree(same(start.inputs,inputs) && same(history.inputs,lost?[lost.input,caller]:[caller]) &&
      same(result.ending,ending) && same(write.payload,command.payload) && write.kind===command.kind &&
      write.atMs===trigger.input.atMs && !write.readonly && start.calls.filter(c=>!c.readonly).length===1 &&
      !start.emits.length && !history.emits.length && same(history.records,
        record?[{method:methodOf(command.kind),payload:command.payload}]:[]),
      "Different stop, adapter handoff or test recipient");
    agree(lost ? history.readStatus==="Cancelled" && history.writeStatus==="Settled" :
      history.writeStatus==="Cancelled","Stop did not retire the expected request");
    return result;
  }
  const a=await replay(false), b=await replay(true);
  agree(same(a,{...b,history:{...b.history,records:[]}}),"Different calls or answers across recipient runs");
  return {prefix,caller,trigger:trigger.input,before,after,ending,write:b.write,
    early:{inputs:first.commits.map(c=>c.input),requests:first.requests},
    empty:a.history,recorded:b.history};
}

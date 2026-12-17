// Keep the decision's old requests distinct from those it creates, even
// if the state, operation, payload and alarm deadline are all repeated.
import {ContractError,sameValue as same} from "../../../runtime/src/index.ts";
import {fault} from "./source-inputs.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";
import {outbox,RequestMismatch,snapshot} from "./replay-commands.mjs";

export function trackWork(claim,before) {
  if (claim.boundary || claim.timer || claim.taskStop || !(before.pending.length || before.timers.length)) return;
  const ledgers=[];
  function onCommit(db) {
    ledgers.push(db.prepare("SELECT timer_id AS id,name,due_at_ms AS due,status FROM timers ORDER BY timer_id").all());
  }
  return {onCommit,ledgers};
}

function priorTimers(ledgers,entered) {
  const before=ledgers.at(-2),after=ledgers.at(-1);
  const active=before.filter(t=>t.status==="Active");
  const expected=before.map(t=>entered && t.status==="Active" ? {...t,status:"Cancelled"} : t);
  checkEarly(same(expected,after.slice(0,before.length)),"Caller altered the wrong timer generation");
  return active.map(({id,name,due})=>({id,name,due,status:entered?"Cancelled":"Active"}));
}

function answerFor(p,cmd,atMs) {
  const choices=p.layout.operations[cmd.kind].replies;
  const simple=Object.keys(choices).find(t=>!["TimedOut","Expired","UncertainCrash"].includes(t) && choices[t]===null);
  const tag=simple??"TimedOut";
  const time=atMs+(simple?0:cmd.timeoutMs);
  if (choices[tag]===null && Number.isSafeInteger(time))
    return {atMs:time,event:{kind:cmd.kind+"::"+tag,attemptId:cmd.attemptId,claimGen:1}};
}

// On the alternate execution hold the sole request in the adapter while
// the caller commits. A reply to a cancelled claim must produce neither
// a decision nor a change to any of the six workflow tables.
async function alternate(p,path,cmd,entered,baseline) {
  const atMs=path.at(-1).input.atMs;
  const answer=answerFor(p,cmd,atMs);
  let live;
  if (!entered && answer) {
    try { live=decideEarly(p,path.at(-1).frame,answer); }
    catch (e) { if (!(fault(e) || e instanceof ContractError)) throw e; }
  }
  async function after(run) {
    const call=run.calls.at(-1),row=outbox(run).find(r=>r.attemptId===cmd.attemptId);
    checkEarly(row?.status===(entered?"Cancelled":"Dispatched") && call?.atMs===atMs &&
      call.attemptId===cmd.attemptId && run.store.ownsClaim(call)===!entered,"Wrong claim after caller");
    if (!entered || !answer) return;
    const saved=snapshot(run),size=run.calls.length;
    const result=await run.step(answer);
    checkEarly(!result.steps.length && same(snapshot(run),saved) && !run.emits.length &&
      run.calls.length===size,"Reply to a cancelled request had an effect");
  }
  try {
    // For a live claim, compare a real settlement to the continuation
    // produced by the machine. For a cancelled claim, try the same
    // answer without manufacturing a machine decision.
    const held=await replayEarly(p,live?[...path,live]:path,undefined,
      {claimBefore:path.length-1,after:live?undefined:after});
    const last=held.commits[path.length-1];
    const adjust=rows=>rows.map(r=>r.attemptId===cmd.attemptId && !entered ? {...r,status:"Dispatched"} : r);
    checkEarly(same(last,{...baseline,attempts:adjust(baseline.attempts)}),
      "Caller committed differently after handoff");
    return {atMs,attemptId:cmd.attemptId,claimGen:1,status:entered?"Cancelled":"Dispatched",
      ...entered && answer && {ignoredReply:answer},
      ...live && {settled:held.commits.at(-1)}};
  } catch (e) { throw new RequestMismatch(e.message); }
}

export async function previousWork(p,path,watch,commits,cell,explored) {
  if (!watch) return;
  const before=path.at(-2).frame, end=path.at(-1);
  const prior=commits.at(-2),last=commits.at(-1);
  const timers=priorTimers(watch.ledgers,cell.entered);
  const requests=before.pending.map(({kind,attemptId,readonly})=>{
    const from=prior.attempts.find(r=>r.attemptId===attemptId)?.status;
    const status=last.attempts.find(r=>r.attemptId===attemptId)?.status;
    checkEarly(["Pending","Dispatched"].includes(from) && status===(cell.entered?"Cancelled":from),
      "Caller changed a previous request differently from its entry rule");
    return {operation:kind,attemptId,readonly:!!readonly,from,status};
  });
  const work={requests,timers};
  const [cmd]=before.pending;
  if (requests.length===1 && requests[0].from==="Pending" && !before.deferred.length &&
    before.now===end.input.atMs && before.timers.every(t=>t.due>before.now) &&
    (cmd.safeUntilMs==null || cmd.safeUntilMs>before.now) && cmd.timeoutMs>0) {
    if (explored) explored.handoffs=(explored.handoffs??0)+1;
    work.held=await alternate(p,path,cmd,cell.entered,last);
  }
  return work;
}

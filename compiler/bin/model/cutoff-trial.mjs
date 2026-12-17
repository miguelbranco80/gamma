// One fresh write on launch, followed by isolated timer-driven retries.
// The model predicts each commit. Only the real pump can claim, call the
// adapter or expire a request. The test adapter answers without advancing time.
import { decision } from "./guided-replay.mjs";
import { methodOf,requireThat,same } from "./load.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

function check(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

function response({kind,attemptId},atMs,sent) {
  return {atMs,event:{kind:kind+(sent?"::TimedOut":"::Expired"),attemptId,claimGen:1,...(!sent && {payload:{at:atMs}})}};
}

// Retain the same links when rendering saved evidence. A settled row alone
// is insufficient to identify an expiry or prove a handoff.
export function linkedTrial(run,pumps,limit) {
  const {requests,calls,trace} = run ?? {};
  if (!Array.isArray(requests) || !requests.length || !Array.isArray(calls) ||
      !Array.isArray(trace) || !same(trace[0],limit.start) ||
      requests.length>limit.queued || calls.length>limit.eligible) return false;
  const expected = [], replies = [];
  for (const [i,row] of requests.entries()) {
    if (!row || row.attemptId!==i+1 || row.readonly!==false ||
        !Number.isSafeInteger(row.timeoutMs) || row.timeoutMs<=0) return false;
    const {atMs,reply,status,...claim} = row;
    const sent = atMs<claim.safeUntilMs;
    if (!pumps.includes(atMs) || (i ? atMs-requests[i-1].atMs<limit.spacingMs : atMs!==limit.start.atMs) ||
        typeof claim.kind!=="string" || methodOf(claim.kind)!==limit.operation || claim.safeUntilMs!==limit.start.atMs+limit.offsetMs ||
        claim.claimGen!==1 || status!=="Settled" || reply!==(sent?"adapter":"expiry") ||
        !sent && (!limit.inclusive || atMs!==claim.safeUntilMs)) return false;
    if (sent) expected.push({...claim,instanceId:"sample",atMs});
    replies.push(response(claim,atMs,sent));
  }
  const answers = [], timers = new Set();
  for (const [i,input] of trace.entries()) {
    if (!i) continue;
    if (!input?.event || !pumps.includes(input.atMs) || input.atMs<trace[i-1].atMs) return false;
    if (!input.event.attemptId) {
      const {timerId,payload} = input.event;
      if (!Number.isSafeInteger(timerId) || timerId<=0 || timers.has(timerId) ||
          !Number.isSafeInteger(payload?.at) || payload.at>input.atMs) return false;
      timers.add(timerId);
      continue;
    }
    const prior = trace[i-1];
    if (prior?.atMs!==input.atMs || !(prior.init || prior.event?.timerId && prior.event.payload?.at<=input.atMs))
      return false;
    answers.push(input);
  }
  return same(calls,expected) && same(answers,replies);
}

export async function cutoffTrial(p,start,pumps,limit) {
  const inputs = [], machine = observingInputs(p.machine,inputs);
  const {operation,offsetMs} = limit;
  const cutoff = start.atMs+offsetMs;
  return scriptedRun({machine},async run=>{
    const trace = [], steps = [], issued = [], requests = [];
    let frame;
    function predict(input,timerId) {
      const next = decision(p,frame,input);
      frame = next.frame;
      requireThat(frame && next.steps.length===1 && !frame.deferred.length && !frame.waiting &&
        frame.pending.length+frame.timers.length<=1,"Expected isolated work");
      steps.push(...next.steps);
      trace.push(timerId ? {atMs:input.atMs,event:{...input.event,timerId}} : input);
      return next;
    }
    const first = predict(start);
    requireThat(frame.pending.length===1,"No initial request");
    await run.step(structuredClone(start));
    const [initial] = checkCommands(run,issued,first);
    check(initial.status==="Pending" && initial.claimGen===0,"Expected an unclaimed initial row");
    for (const atMs of pumps) {
      const [timer] = frame.timers;
      const due = timer && timer.due<=atMs;
      const alarms = run.store.findDueTimers("sample",atMs);
      check(same(alarms.map(t=>[t.name,t.dueAtMs]),due ? [[timer.name,timer.due]] : []),"Different timer due in SQLite");
      const firing = due ? predict({atMs,event:{kind:timer.name,timerId:1,payload:{at:timer.due}}},alarms[0].timerId) : {queued:[]};
      const [command] = frame.pending;
      const prior = run.calls.length;
      const sent = !!command && atMs<cutoff;
      let reply;
      if (command) {
        requireThat(!command.readonly && methodOf(command.kind)===operation &&
          machine.inputs.replies.has(command.kind+"::TimedOut"),"Expected a dated write with a timeout reply");
        reply = predict(response(command,atMs,sent));
        requireThat(!frame.pending.length,"Expected a wait after each reply");
      }
      await run.pumpAt(atMs);
      const rows = checkCommands(run,issued,firing);
      check(run.calls.length===prior+Number(sent) && run.claims.length===issued.length,
        "Different dispatch or expiry at the cutoff");
      if (command) {
        const row = rows.at(-1), call = run.calls[prior];
        check(row.attemptId===command.attemptId && row.claimGen===1 && (sent ?
          row.status==="Dispatched" && call.atMs===atMs && run.store.ownsClaim(call) :
          row.status==="Settled"),"Missing live handoff or immediate expiry");
        // Resolve held calls with the TimedOut tag on this same clock tick.
        // At equality there is no call to resolve. Expired must have committed.
        await run.finish(true);
        const settled = checkCommands(run,issued,reply);
        check(settled.every(r=>r.status==="Settled"),"Unsettled request after a committed reply");
        requests.push({atMs,...settled.at(-1),reply:sent?"adapter":"expiry"});
      }
      check(same(run.trace,steps) && same(inputs,trace) && same(run.state(),frame.state),
        "SQLite committed a different timed history");
    }
    const result = {trace:inputs,requests,calls:run.calls};
    check(linkedTrial(result,pumps,limit),"SQLite contradicts a timed bound or the scripted handoff");
    return result;
  },{startMs:start.atMs});
}

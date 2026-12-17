// Observe a real claim and either execSend or a committed expiry.
// A Settled status or a terminal state alone does not distinguish them.
import {expiry,issue,opening,sameCommand,schedules,summary} from "./claim-contrast-trial.mjs";
import {instant} from "./clock-contrast-replay.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {commitStep} from "./guided-replay.mjs";
import {hash,same} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {scriptedRun} from "./scripted-run.mjs";

const claim=command=>({instanceId:"sample",...command,claimGen:1});
const calls=(command,atMs)=>[{...claim(command),atMs,boot:1}];
const stored=(db,id)=>db.prepare("SELECT * FROM outbox WHERE instance_id='sample' AND attempt_id=?").get(id);
const prefix=(history,input,reads,queue)=>hash(JSON.stringify([history,input,reads,queue]));

async function replay(p,path,{queue,claimedAtMs,atMs,next}) {
  const inputs=[],machine=observingInputs(p.machine,inputs),witness={states:[]};
  const last=path.at(-1), [cmd]=last.queued[0];
  const pause=claimedAtMs!==atMs ? {attemptId:cmd.attemptId,untilMs:atMs} : undefined;
  return scriptedRun({...p,machine},async run=>{
    const {store}=run,issued=[];
    let rows;
    for (const step of path) {
      await commitStep(run,structuredClone(step),check);
      check(same(run.state(),step.frame.state) && same(store.getContext("sample"),step.frame.context),
        "Different stored prefix before the claim");
      rows=checkCommands(run,issued,step);
    }
    const before=stored(store.db,cmd.attemptId), reads=run.calls.slice();
    const live=rows.filter(r=>r.status==="Pending" || r.status==="Dispatched");
    check(same(live.map(r=>r.attemptId),[cmd.attemptId]) &&
      same(inputs,path.map(s=>s.input)) && same(witness.states,path.map(s=>s.frame.state)) &&
      before?.status==="Pending" && before.claim_gen===0 && reads.every(c=>c.readonly) &&
      !store.findDueTimers("sample",Number.MAX_SAFE_INTEGER).length &&
      !store.db.prepare("SELECT 1 FROM deferred_inbox").get(),"Different pending request, input or timer");
    const count=run.claims.length;
    const steps=await run.pumpAt(claimedAtMs);
    const after=stored(store.db,cmd.attemptId);
    const leaseMs=store.leaseDurationMs, leaseUntilMs=claimedAtMs+leaseMs;
    const changes={claim_gen:1,status:next?"Settled":"Dispatched",boot_id:store.bootId,lease_until_ms:leaseUntilMs};
    check((!pause || pause.claimedAtMs===claimedAtMs) && !store.db.isTransaction &&
      same(run.claims.slice(count),[claim(cmd)]) && same({...after},{...before,...changes}) &&
      store.ownsClaim(claim(cmd))===!next,"Different claim generation, lease or settlement");
    checkCommands(run,issued,{queued:[]});
    const delivered=inputs.slice(path.length), actual=run.calls.slice(reads.length);
    check(same(delivered,next?[next.input]:[]) && same(actual,next?[]:calls(cmd,atMs)) &&
      same(steps,next?.steps??[]) && same(run.state(),(next??last).frame.state) &&
      !run.emits.length,"Different adapter call or expiry at the cutoff");
    // Link each independently checked queue to one shared history.
    const result={queue,claimedAtMs,atMs,leaseMs,leaseUntilMs,claim:run.claims.at(-1),
      prefix:prefix(summary(path),last.input.event,reads,issue(last)),
      status:next?"expired":"adapter",calls:actual,delivered,state:run.state()};
    return {reads,result};
  },{startMs:path[0].input.atMs,witness,pause});
}

export function auditClaims(row) {
  const {state,event,operation,key,offsets,from,shiftMs,history,input,savedMs,openedAtMs,early,late,points}=row;
  check(["saved","queue"].includes(from) && Number.isSafeInteger(shiftMs) && history[0].input.init &&
    history.every(({input},i)=>Number.isSafeInteger(input.atMs) && input.atMs>=(history[i-1]?.input.atMs??0)) &&
    history.at(-1).state.tag===state && input.kind===event && input.eventId &&
    opening(history,state)===openedAtMs && Number.isSafeInteger(savedMs) && savedMs===openedAtMs+offsets[key] &&
    Object.entries(offsets).every(([k,n])=>Number.isSafeInteger(n) &&
      instant(history.at(-1).state,k)===openedAtMs+n),"Changed opening or saved date");
  check(history.at(-1).input.atMs<=early.atMs && early.atMs<late.atMs && late.atMs<savedMs &&
    sameCommand(early.command,late.command),"Expected two different queue times for the same request");
  for (const {command:c,atMs} of [early,late]) {
    check(Number.isSafeInteger(atMs) && Number.isSafeInteger(c.safeUntilMs) && c.safeUntilMs>atMs &&
      c.kind===operation && c.readonly===false &&
      c.safeUntilMs-savedMs===shiftMs+(from==="queue"?atMs-openedAtMs:0),
      "Stored cutoff differs from its proved equation");
  }
  const wanted=schedules(row);
  check(wanted.length===points.length,"Missing worker control");
  for (const [i,p] of points.entries()) {
    const {queue,claimedAtMs,atMs}=wanted[i], {command,state:queued}=row[queue];
    const expired=atMs>=command.safeUntilMs;
    check(p.prefix===prefix(history,input,row.reads,row[queue]) &&
      same([p.queue,p.claimedAtMs,p.atMs],[queue,claimedAtMs,atMs]) && same(p.claim,claim(command)) &&
      Number.isSafeInteger(p.leaseMs) && p.leaseMs>0 && p.leaseMs===points[0].leaseMs &&
      Number.isSafeInteger(p.leaseUntilMs) && p.leaseUntilMs===claimedAtMs+p.leaseMs &&
      p.status===(expired?"expired":"adapter") && same(p.calls,expired?[]:calls(command,atMs)) &&
      same(p.delivered,expired?[expiry(command,atMs)]:[]) && (expired || same(p.state,queued)),
      "Different delayed handoff or expiry");
  }
  check(same(points.at(-1).state,points.find(p=>p.queue==="late" && p.atMs===late.command.safeUntilMs).state),
    "Pausing a claim changed the expiry decision");
}

export async function replayClaims(p,{claim,run,paths},jobs,explored) {
  const points=[];
  let reads;
  for (const job of jobs) {
    explored.stores++;
    try {
      const observed=await replay(p,paths[job.queue],job);
      reads??=observed.reads;
      check(same(observed.reads,reads),"Different adapter calls before the write");
      points.push(observed.result);
    } catch (err) { throw new RequestMismatch(err.message); }
  }
  const row={...claim,...run,reads,points};
  auditClaims(row);
  return row;
}

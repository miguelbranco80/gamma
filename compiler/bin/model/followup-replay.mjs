// Existing remote histories are suggestions. Run a new ordinary build,
// compare the exact order and arguments of the successful validators,
// and read the resulting commands back from a new SQLite store.
import {sameValue} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {requireThat} from "./load.mjs";
import {replayRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {queuedWriter} from "./writer-exchanges.mjs";

export function observing(m,seen,sqlite=false) {
  const writer=m.local?.role==="writer";
  return {...m,step(...args) {
    seen.push(["step",args[1].kind]);
    return m.step(...args);
  },protocol:{...m.protocol,reply(kind,result) {
    m.protocol.reply(kind,result);
    seen.push(["reply",kind,structuredClone(result)]);
  },event(event) {
    m.protocol.event(event);
    if (sqlite && (event.attemptId || event.kind===m.local?.reply)) seen.push(["event",structuredClone(event)]);
  },exchange(...args) {
    const result=m.protocol.exchange(...args);
    seen.push(["exchange",...structuredClone(args.slice(0,writer?5:4))]);
    return result;
  },decision(...args) {
    const result=m.protocol.decision(...args);
    seen.push(["decision",...structuredClone(args.slice(0,writer?4:3))]);
    return result;
  }}};
}

export async function followupReplay(p,fresh,row,link) {
  const samples=[];
  for (const example of row.examples) {
    if (!example.request && !example.requests?.length && !example.caller?.waiting) continue;
    const expected=[],seen=[],path=[];
    const {head,tail}=example.inputs[0].init;
    const queue=example.assigned && {operation:link.peer.operation,head,tail};
    if (example.resumed) requireThat(queue && tail.tag==="Some" && example.assigned.length===2,
      "Expected a remaining caller for a queued request");
    const remaining=example.resumed && {operation:queue.operation,head:tail.value,tail:{tag:"None"}};
    const original={...p,machine:observing(p.machine,expected)};
    // The direct model has no queue. For a Writer, check the exchange
    // below with the assigned prefix, and validate the decision with it.
    const direct=queue?queuedWriter({...original,checks:undefined},queue,remaining):original;
    for (const input of structuredClone(example.inputs)) {
      const prior=path.at(-1)?.frame, event=input.event;
      // directReplyStep validates the exchange in the original program.
      // Independently predict which saved command SQLite must use.
      if (event?.attemptId) {
        const command=prior.pending.find(c=>c.attemptId===event.attemptId);
        check(command && command.kind===event.kind.split("::")[0],"Unknown reply request");
        const tag=event.kind.split("::")[1];
        if (tag!=="Expired" && tag!=="UncertainCrash")
          expected.push(["reply",command.kind,{tag,...event.payload!==undefined && {value:event.payload}}]);
        const exchange=[command.kind,command.payload??null,prior.context,{tag,value:event.payload},...queue?[queue]:[]];
        if (queue) {
          requireThat(event.claimGen===1 && !event.timerId && !prior.waiting,"Invalid assigned reply");
          p.machine.protocol.exchange(...exchange);
        }
        expected.push(["event",{...event,payload:event.payload}],["exchange",...exchange]);
      }
      const step=directReplyStep(direct,prior,input,new Set());
      requireThat(step,"Could not reconstruct the direct reply prefix");
      const advance=!!remaining && path.length===example.inputs.length-1;
      requireThat(!queue || step.observation.transfers.length===Number(advance),
        "Unexpected queue advance in follow-up history");
      path.push(step);
    }
    const observed={...fresh,machine:observing(fresh.machine,seen,true)};
    const {actual,handoff}=link?await link.run(observed,path,row,example):
      {actual:await replayRemote(observed,path,row.claim,example.target)};
    if (handoff) {
      // The second fresh replay repeats this caller through flush.
      // Assignment and Writer startup each recheck the stored subject.
      const call=actual.caller.waiting;
      const assigned=["exchange",call.operation,call.subject,actual.context,undefined];
      expected.push(...expected,assigned,assigned);
    }
    check(sameValue(expected,seen),"Different reply or decision validation in SQLite");
    check(sameValue(actual,example),"Different follow-up history in fresh SQLite replay");
    const {target,index,source,inputs,context,prior,schedule}=actual;
    const commands=actual.requests??[actual.request??actual.caller?.waiting];
    const active=row.claim.cells[target.i].sites??commands.map((_,i)=>i);
    samples.push({target,index,active,source,inputs,context,prior,commands,nextAttemptId:schedule.nextAttemptId,
      ...handoff && {handoff},...queue && {queue,assigned:actual.assigned},
      ...remaining && {remaining,resumed:actual.resumed}});
  }
  return samples;
}

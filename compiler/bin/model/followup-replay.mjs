// Existing remote histories are suggestions. Run a new ordinary build,
// compare the exact order and arguments of the successful validators,
// and read the resulting commands back from a new SQLite store.
import {sameValue} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {requireThat} from "./load.mjs";
import {replayRemote} from "./remote-replay.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";

function observing(m,seen,sqlite=false) {
  return {...m,step(...args) {
    seen.push(["step",args[1].kind]);
    return m.step(...args);
  },protocol:{...m.protocol,reply(kind,result) {
    m.protocol.reply(kind,result);
    seen.push(["reply",kind,structuredClone(result)]);
  },event(event) {
    m.protocol.event(event);
    if (sqlite && event.attemptId) seen.push(["event",structuredClone(event)]);
  },exchange(...args) {
    const result=m.protocol.exchange(...args);
    seen.push(["exchange",...structuredClone(args.slice(0,4))]);
    return result;
  },decision(...args) {
    const result=m.protocol.decision(...args);
    seen.push(["decision",...structuredClone(args.slice(0,3))]);
    return result;
  }}};
}

export async function followupReplay(p,fresh,row) {
  const samples=[];
  for (const example of row.examples) {
    if (!example.request && !example.requests?.length) continue;
    const expected=[],seen=[],path=[];
    const direct={...p,machine:observing(p.machine,expected)};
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
        expected.push(["event",{...event,payload:event.payload}],
          ["exchange",command.kind,command.payload??null,prior.context,{tag,value:event.payload}]);
      }
      const step=directReplyStep(direct,prior,input,new Set());
      requireThat(step,"Could not reconstruct the direct reply prefix");
      path.push(step);
    }
    const actual=await replayRemote({...fresh,machine:observing(fresh.machine,seen,true)},path,row.claim,example.target);
    check(sameValue(expected,seen),"Different reply or decision validation in SQLite");
    check(sameValue(actual,example),"Different follow-up history in fresh SQLite replay");
    const {target,index,source,inputs,context,prior,schedule}=actual;
    const commands=actual.requests??[actual.request];
    const active=row.claim.cells[target.i].sites??commands.map((_,i)=>i);
    samples.push({target,index,active,source,inputs,context,prior,commands,nextAttemptId:schedule.nextAttemptId});
  }
  return samples;
}

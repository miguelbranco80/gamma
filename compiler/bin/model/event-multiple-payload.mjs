// A generated argument assertion can throw while the send is being
// constructed. No decision or outbox list exists at this point. Observe
// allocation order on both builds and check the failed field separately.
import {defineValues,RefinementError,sameValue} from "../../../runtime/src/index.ts";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {refusalSnapshot} from "./event-refusal.mjs";
import {requestPins} from "./event-requests.mjs";
import {valueTerm} from "./event-values.mjs";
import {and} from "./induction-logic.mjs";
import {same,wireKey} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {valid} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

const no=t=>"(not "+t+")";
const failure=e=>({error:e.name,name:e.typeName,predicate:e.predicate,value:e.value});
export {failure as argumentFailure,observe as observeRequests};

function observe(m,record) {
  return {...m,step(prior,event,allocate,atMs,context,...rest) {
    if (!record.calls) return m.step(prior,event,allocate,atMs,context,...rest);
    if (record.admitted) check(sameValue(record.admitted.shift(),event),"SQLite skipped input validation");
    record.onStep?.(event);
    const call=structuredClone({prior,event,atMs,context,allocated:[]});
    if (call.event.payload===undefined) delete call.event.payload;
    record.calls.push(call);
    const next=()=>{ const id=allocate(); call.allocated.push(id); return id; };
    try {
      const out=m.step(prior,event,next,atMs,context,...rest);
      call.out=structuredClone(out);
      return out;
    } catch (e) { record.error=e; throw e; }
  },protocol:{...m.protocol,event(event) {
    const result=m.protocol.event(event);
    if (record.admitted) record.admitted.push(structuredClone(event));
    return result;
  },decision(...args) {
    if (record.calls) {
      const c=record.calls.at(-1);
      check(c?.out && !c.validated && sameValue(args.slice(0,3),[m.version,c.out,c.context]),
        "Different decision validated before payload failure");
      c.validated=true;
    }
    try { return m.protocol.decision(...args); }
    catch (e) { record.validationError=e; throw e; }
  }}};
}

// Neither an invalid caller nor a state/emit/guard check after step
// returned can be credited to construction of an outbound payload.
function attempt(p,frame,input,error) {
  if (!valid(p,input)) return;
  const record={calls:[]};
  try { decideEarly({...p,machine:observe(p.machine,record)},frame,input); }
  catch (e) {
    if (e===record.error && e instanceof RefinementError && sameValue(failure(e),failure(error))) return record.calls;
    throw e;
  }
}

async function confirm(p,path,input,calls,expected) {
  const record={}, machine=observe(p.machine,record);
  async function after(run) {
    const alarm=input.event.timerId;
    if (alarm) {
      input={...input,event:{...input.event,timerId:run.due(input)}};
      calls[0].event.timerId=input.event.timerId;
    }
    const before=refusalSnapshot(run);
    record.calls=[];
    record.admitted=[];
    let error;
    try { if (alarm) await run.fireForRefusal(input); else await run.step(input); }
    catch (e) { error=e; }
    check(!record.admitted.length && error instanceof RefinementError && record.error===error && sameValue(failure(error),expected) &&
      sameValue(record.calls,calls),"SQLite did not reproduce the same request payload failure");
    check(same(before,refusalSnapshot(run)),"Payload failure changed durable work or observations");
  }
  const {commits}=await replayEarly({...p,machine},path,undefined,{after});
  return [...commits.map(c=>c.input),input];
}

// A timeout evaluation marks each send, even when the same operation
// occurs twice on one source line. Bound the field search to this send.
export function payloadObligation({plan,h,guards,strings,parts},p,active,site,call,error) {
  const [r]=h.routes, send=r.sends[site], {operation,line}=send;
  const ends=h.sites.flatMap((s,i)=>s.kind==="timeout"?[i]:[]);
  if (ends.length!==r.sends.length || ends.some((n,i)=>h.sites[n].label!==r.sends[i].operation+".timeout")) return;
  const fields=p.layout.operations[operation].payload[1];
  const candidates=h.sites.slice((ends[site-1]??-1)+1,ends[site]).filter(s=>{
    if (s.kind!=="value" || !s.label.startsWith(operation+".")) return false;
    const key=s.label.slice(operation.length+1);
    return fields[wireKey(key)]===error.typeName && send.fields["sent."+key];
  });
  if (candidates.length!==1) return;
  const [target]=candidates, field="sent"+target.label.slice(operation.length);
  try { defineValues(p.layout.types).check(error.typeName,error.value,target.label); return; }
  catch (e) {
    if (!(e instanceof RefinementError && sameValue(failure(e),failure(error)))) return;
  }
  const earlier=h.sites.slice(0,h.sites.indexOf(target));
  if (!target.safe || earlier.some(s=>!s.safe)) return;
  const atoms=[...strings];
  const pins=requestPins(h,{...call,inputs:[call]},atoms);
  if (typeof error.value==="string" && !atoms.includes(error.value)) atoms.push(error.value);
  const literal=valueTerm({literal:error.value},send.shape[field],h,atoms);
  const base=and([h.domain,h.valid,pins.decision]);
  const selected=and([r.when,...r.sends.map((s,i)=>active.includes(i)?s.when:no(s.when)),
    ...earlier.map(s=>"(=> "+s.when+" "+s.safe+")"),target.when,no(target.safe),
    "(= "+send.fields[field]+" "+literal+")"]);
  const text=plan.smt+"; "+plan.digest+" · "+h.from+" + "+h.event+" L"+h.line+"\n"+
    "; Request "+(site+1)+" · "+target.label+" L"+line+" · text atoms "+JSON.stringify(atoms)+"\n"+
    "; Valid decision input? Wrong site, prior evaluation error or different rejected value?\n"+
    query(base)+query(and([base,no(selected)]))+guards+
    "; Can that same linked payload violate its type before checking a guard?\n"+
    query(and([base,parts[site].denied,no(parts[site].typed)]));
  const expected=["sat","unsat","sat"];
  return {text,expected,field,rule:{...failure(error),operation,line}};
}

export async function payloadRefusal(spec,p,fresh,path,input,error,active,site,limits,explored) {
  if (explored.decisions>=limits.decisions) return;
  explored.decisions++;
  const frame=path.at(-1).frame, calls=attempt(p,frame,input,error);
  if (calls?.length!==1) return;
  const [call]=calls, {allocated,prior,context}=call;
  if (active[allocated.length-1]!==site || !allocated.every((id,i)=>id===frame.next+i)) return;
  const proof=payloadObligation(spec,p,active,site,call,error);
  if (!proof || solve(proof.text,limits)!==proof.expected.join("\n")) return;
  const {rule,text,expected,field}=proof;
  const inputs=await confirm(fresh,path,input,calls,failure(error));
  const refusal={rule,inputs,prior,context,site,field,allocated};

  // Move the caller just before the entry that releases it. Check the
  // release and the failed replay in a separate SQLite transaction.
  const trigger=path.at(-1).input, priorFrame=path.at(-2)?.frame;
  if (explored.decisions+2<=limits.decisions && input.event.eventId && trigger.event?.eventId && path.at(-1).entries[0] &&
      p.machine.source.states[priorFrame.state.tag]?.defer.includes(input.event.kind)) {
    explored.decisions++;
    const queued=decideEarly(p,priorFrame,{...input,atMs:priorFrame.now});
    if (queued?.steps[0].deferred && queued.frame.deferred.length===1) {
      explored.decisions++;
      const replay=attempt(p,queued.frame,trigger,error);
      // SQLite retains the caller receipt separately from the payload.
      if (replay?.length===2 && replay[0].out.entered && replay[0].validated && sameValue(replay[1],call)) {
        delete replay[1].event.eventId;
        const history=await confirm(fresh,[...path.slice(0,-1),queued],trigger,replay,failure(error));
        refusal.replay={inputs:history,prior:priorFrame.state,decision:1,event:replay[1].event};
      }
    }
  }
  return {refusal,text,expected};
}

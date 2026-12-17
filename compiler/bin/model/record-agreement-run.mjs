// The solver supplies inputs only. Reproduce a difference on a guarded
// build in a fresh store. Use direct steps with an empty FIFO so the
// decision and the durable state coincide in this particular history.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {valueAt} from "./event-values.mjs";
import {eventSamples} from "./event-words.mjs";
import {readableInputs} from "./example-values.mjs";
import {recordEquations} from "./record-agreement-proof.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

export const agreementBounds={...prefixLimits,steps:10,perGoal:24,paths:24,decisions:240,stores:6,rows:16,
  exampleMagnitude:10};
const get=(value,path)=>path.split(".").reduce((x,k)=>Object.hasOwn(x??{},k)?x[k]:undefined,value);

export function changedFields(row,{next,request},decision) {
  check(next.tag===row.to && request?.kind===row.operation && request.readonly===(row.kind==="read"),
    "Different destination or operation in record comparison");
  const a=get({next:next.value},row.next), b=get({sent:request.payload},row.sent);
  const changes=[];
  for (const field of row.fields) {
    const {path,type}=field;
    const left=get(a,path), right=get(b,path);
    check([left,right].every(v=>type==="String"?typeof v==="string":type==="Bool"?typeof v==="boolean":
      Number.isSafeInteger(v)),"Missing or invalid record field");
    if (decision) {
      const [x,y]=recordEquations(row,decision.cell,field);
      const vars={...decision.vars,sent:request.payload};
      check(left===valueAt(x,vars) && right===valueAt(y,vars),"Different field on the checked record exit");
    }
    if (left!==right) changes.push({path,next:left,sent:right});
  }
  check(same(a,b)===!changes.length,"Incomplete record measurement");
  return changes;
}

// Several returns can have the same destination and even send the same
// command. Use the previously proved partition to identify this exit.
function selected(row,claim,prior,context,{event,atMs}) {
  if (prior?.tag!==row.state || event?.kind!==row.event) return false;
  const vars={saved:prior.value,start:context,input:event.payload,now:atMs};
  const cells=claim.cells.filter(c=>!c.condition || matchesCondition(c.condition,vars));
  if (cells.length===1 && cells[0].index===row.index) return {cell:cells[0],vars};
}

export function verifyDifference(row,claim,example) {
  const {inputs,prior,context,request,source,first}=example, last=inputs.at(-1);
  const [operation,tag]=row.event.split("::"), decision=selected(row,claim,prior,context,last);
  check(inputs.length>=2 && inputs[0].init && inputs[0].atMs===0 && decision &&
    Number.isSafeInteger(first) && first>0 && request.attemptId===first+row.ordinal &&
    request.status==="Pending" && request.claimGen===0 &&
    (tag ? source?.kind===operation && source.attemptId<first &&
      source.status==="Settled" && source.attemptId===last.event.attemptId &&
      source.claimGen===1 && last.event.claimGen===1 : !source && last.event.eventId),
    "Different committed exit, reply or request in record comparison");
  const changes=changedFields(row,example,decision);
  check(changes.length && same(changes,example.changes),"Missing or changed record difference");
}

async function commit(p,row,claim,path) {
  const first=path.at(-2).frame.next;
  const {selected:s,commits,requests}=await eventTransaction(p,path,0,{validation:true,inspectCommit(db,i) {
    const env=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON instance_id=id WHERE id='sample'").get();
    check(env?.machine_name===p.machine.name && same(JSON.parse(env.state_json),path[i].frame.state) &&
      same(JSON.parse(env.context_json),path[i].frame.context) &&
      !db.prepare("SELECT 1 FROM outbox WHERE instance_id<>'sample'").get(),
      "SQLite changed record ownership, context or state");
  }});
  const {prior,context,step,input}=s, next=step.state;
  const request=requests.find(q=>q.attemptId===step.queued[row.ordinal]);
  const source=requests.find(q=>q.attemptId===input.attemptId);
  check(!step.ignored && !step.deferred && step.phase==="Step" && commits.at(-1).decisions.length===1 &&
    same(next,commits.at(-1).state),"Unexpected replay at record comparison");
  const changes=changedFields(row,{next,request});
  const example={inputs:commits.map(c=>c.input),prior,context,first,next,request,...source && {source},changes};
  verifyDifference(row,claim,example);
  return example;
}

export async function findDifference(plan,p,fresh,h,rule,row,goal,stats,gaps) {
  const bounds=agreementBounds, full=()=>stats.decisions>=bounds.decisions || stats.stores>=bounds.stores;
  function take(frame,input) {
    if (full() || input.atMs>bounds.elapsedMs || !valid(p,input) ||
        /::(UncertainCrash|Expired)$/.test(input.event?.kind)) return;
    stats.decisions++;
    return directReplyStep(p,frame,input,gaps);
  }
  function differs(path) {
    const {state,context}=path.at(-2).frame, {input,frame,queued}=path.at(-1);
    return selected(row,rule.claim,state,context,input) &&
      changedFields(row,{next:frame.state,request:queued[0][row.ordinal]}).length;
  }
  async function visit(steps,path=[]) {
    const step=steps[path.length], frame=path.at(-1)?.frame;
    if ((frame?.state.tag??null)!==step.from) return;
    const seeds=inputsFor(p,step,frame,gaps);
    for (const input of eventSamples(plan,step,frame,seeds)) {
      if (full()) return;
      if (p.machine.inputs.events.has(step.event)) input.event.eventId="agreement-"+path.length;
      const move=take(frame,input);
      if (!move) continue;
      let more=[...path,move];
      if (more.length<steps.length) {
        if (move.frame.state.tag!==step.to) continue;
        const hit=await visit(steps,more);
        if (hit) return hit;
        continue;
      }
      if (!differs(more)) continue;
      // A synthetic input such as "yard-1" is often easier to interpret
      // than an arbitrary UI string chosen by the model.
      for (const inputs of readableInputs(more.map(x=>x.input))) {
        const trial=[];
        for (const input of inputs) {
          const next=take(trial.at(-1)?.frame,input);
          if (!next || next.frame.state.tag!==more[trial.length].frame.state.tag) break;
          trial.push(next);
        }
        if (trial.length===more.length && differs(trial)) { more=trial; break; }
      }
      stats.stores++;
      try { return await commit(fresh,row,rule.claim,more); }
      catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,100));
      }
    }
  }
  for (const {steps} of proposals(plan,[{h,goal}],{explored:{assignments:0}},gaps,bounds)) {
    if (full()) break;
    const hit=await visit(steps);
    if (hit) return hit;
  }
}

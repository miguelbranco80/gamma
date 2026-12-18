// Insert one extra submission while keeping the original two intact.
// Check the queued number in fresh SQLite even if all displays agree.
import {checkEarly as check} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {valid} from "./source-inputs.mjs";

const value=(e,k)=>observed({input:e.event.payload},k);
const amounts=q=>q.rows.filter(r=>r.min || r.max);

export function auditPair(q,{inputs,request}) {
  const [start,...events]=inputs;
  const number=observed({sent:request.payload},q.sent);
  check(request.kind===q.operation && !request.readonly && request.status==="Pending" &&
    events.every(e=>e.event.kind===q.event) && Number.isSafeInteger(number),"Unmatched queued number");
  for (const {which,input,key,min,max,different} of amounts(q)) {
    const relevant=events.filter(e=>!key || value(e,key.input)===observed({start:start.init},key.start));
    const latest=relevant.at(-1),earlier=which==="first"?relevant[0]:relevant.at(-2);
    check(relevant.length>=2 && latest===events.at(-1),"A queued number has no caller pair");
    const a=value(earlier,input),b=value(latest,input);
    check(Number.isSafeInteger(a) && Number.isSafeInteger(b) &&
      (!min || Math.min(a,b)===number) && (!max || Math.max(a,b)===number) &&
      different.every(k=>typeof value(earlier,k)==="string" && typeof value(latest,k)==="string" &&
        value(earlier,k)!==value(latest,k)),"SQLite caller history violates the proved selection");
  }
  return number;
}

async function replay(p,q,inputs) {
  const path=[];
  for (const input of structuredClone(inputs)) {
    if (p.machine.terminalTags.has(path.at(-1)?.frame.state.tag) || !valid(p,input)) return;
    const step=directReplyStep(p,path.at(-1)?.frame,input,new Set());
    if (!step || step.observation.emits.length || path.length+1<inputs.length && step.queued.flat().length) return;
    path.push(step);
  }
  const [sent,extra]=path.at(-1).queued.flat();
  if (!sent || extra || sent.readonly || sent.kind!==q.operation) return;
  const {commits,requests}=await eventTransaction(p,path,0,{validation:true});
  check(same(commits.map(c=>c.input),inputs) && requests.length===1 &&
    same(requests[0].payload,sent.payload) && requests[0].attemptId===sent.attemptId,
    "Changed caller prefix or amount in SQLite");
  const run={inputs,request:requests[0]};
  auditPair(q,run);
  return run;
}

export async function pairRuns(p,q,examples) {
  const row=amounts(q)[0];
  if (!row) return;
  const options=examples.filter(x=>x.request.kind===q.operation);
  let result;
  for (const x of options.slice(0,4)) {
    const {inputs}=x,[start,first,last]=inputs;
    const before=await replay(p,q,inputs);
    if (!before) continue;
    check(same(x.request,before.request),"Different caller queue on replay");
    result={before};
    const a=value(first,row.input),b=value(last,row.input);
    const prefers=n=>Number(row.which==="previous" && row.min!==row.max &&
      (row.min?Math.min(n,b)!==Math.min(a,b):Math.max(n,b)!==Math.max(a,b)));
    const values=[...new Set([b,a+1,a-1,b+1,b-1])].sort((x,y)=>prefers(y)-prefers(x));
    for (const n of values) {
      if (!Number.isSafeInteger(n) || n===a) continue;
      const extra=structuredClone(first);
      extra.event.eventId="additional-submission";
      if (inputs.some(i=>i.event?.eventId===extra.event.eventId)) continue;
      const keys=wire(row.input).split(".").slice(1),key=keys.pop();
      const parent=keys.reduce((x,k)=>x[k],extra.event.payload);
      requireThat(parent[key]===a,"Missing numeric caller field");
      parent[key]=n;
      const after=await replay(p,q,[start,first,extra,last]);
      if (after) {
        return {before,after,input:row.input};
      }
    }
  }
  return result;
}

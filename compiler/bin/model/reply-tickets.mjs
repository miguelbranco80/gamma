// A Writer can answer the right waiting address with a receipt carrying
// another ticket's record. Change only a simulated remote answer. The
// task's input must come from the Writer transaction in both fresh runs.
import {same} from "./load.mjs";
import {named} from "./whole-record.mjs";

const get=(root,path)=>path.reduce((x,k)=>x?.[k],root);
const body=e=>e.input.event.payload;

// One unique occurrence of the actual local subject type on each side.
// No name comparison and no unilateral edit of a waiting caller.
export function otherTicket(p,base,tryPlan) {
  const {layout}=p.writer, op=layout.operations[p.local.operation];
  const i=base.steps.findIndex(s=>s.slot===0);
  if (typeof op?.payload!=="string" || i<1) return;
  const [cmd]=base.steps[i-1].frame.pending;
  if (!cmd?.readonly) return;
  const remote=layout.operations[cmd.kind], receipt=base.steps[i].reply;
  const locate=t=>named(layout,t,"root").get(op.payload)?.split(".").slice(1);
  let request,answer;
  try {
    request=locate(remote.payload);
    answer=locate(remote.replies[receipt.tag]);
  } catch {return;} // Unsupported or over-budget record layout.
  const [first,second]=base.callers;
  if (!request?.length || !answer?.length || same(first.wait.subject,second.wait.subject) ||
      !same(get(cmd.payload,request),first.wait.subject) ||
      !same(get(receipt.value,answer),first.wait.subject)) return;
  const proposal=structuredClone(base);
  const target=get(proposal.steps[i].reply.value,answer.slice(0,-1));
  target[answer.at(-1)]=structuredClone(second.wait.subject);
  const plan=tryPlan(proposal);
  if (!plan || !same(plan.callers[0].frame,first.frame) || !same(plan.callers[1].frame,second.frame) ||
      !same(plan.steps.map(t=>t.frame),base.steps.map(t=>t.frame))) return;
  return {kind:"other-ticket",slot:0,plan,swap:{request,answer}};
}

// Confirm the complete edit, both records, the read claim and the two
// commits. A changed command or earlier answer invalidates the control.
export function exchanged(a,b,other,{request,answer}) {
  if (!a || !b || !other || !request?.length || !answer?.length || a.slot!==0 || b.slot!==0 ||
      other.slot!==1 || a.instance===other.instance || other.batch!==a.batch ||
      same(a.subject,other.subject) || !same(a.writer.claim,b.writer.claim) ||
      !same(a.answeredBefore,[false,false]) || !same(b.answeredBefore,[false,false]) ||
      !same(a.answeredAfter,[true,false]) || !same(b.answeredAfter,[true,false]) ||
      !same(a.history.slice(0,-1),b.history.slice(0,-1)) ||
      !same(a.state,b.state) || !same(a.views,b.views) ||
      !same(get(a.writer.claim.payload,request),a.subject) ||
      !same(get(body(a),answer),a.subject)) return false;
  const expected=structuredClone(body(a));
  get(expected,answer.slice(0,-1))[answer.at(-1)]=other.subject;
  return same(expected,body(b)) && same(a.history.at(-1).answer,body(a)) &&
    same({...a.history.at(-1),answer:expected},b.history.at(-1));
}

function choice(a,b) {
  const {payload,views}=b.change;
  if (payload.length!==1 || typeof payload[0].before!=="boolean" || views.length!==1 ||
      ![views[0].before,views[0].after].every(s=>typeof s==="string") ||
      !same(a.writer.claim,b.writer.claim) || !same(a.history.slice(0,-2),b.history.slice(0,-2))) return;
  const prior=a.history.slice(0,-2).filter(t=>t.instanceId===a.batch);
  const writes=prior.flatMap(t=>t.issued??[]).filter(c=>!c.readonly &&
    Object.values(c.payload).some(v=>same(v,a.subject)));
  if (writes.length!==1) return;
  const [w]=writes, flags=Object.keys(w.payload).filter(k=>typeof w.payload[k]==="boolean");
  if (flags.length!==1 || !prior.some(t=>t.replyTo?.attemptId===w.attemptId &&
      t.event.startsWith(w.kind+"::"))) return;
  const left=w.kind+"."+flags[0]+"="+w.payload[flags[0]];
  const right=a.writer.claim.kind+"."+payload[0].path.join(".");
  return "Same "+left+" · flipping only "+right+" gave "+JSON.stringify(views[0].before)+
    " or "+JSON.stringify(views[0].after)+".";
}

// A single request argument and a single remote answer. Check that
// varying the answer alone changed one field in the actual pending call.
function transfer(a,b) {
  const {prefix,subject}=b.change;
  if (prefix.length!==1 || subject.length!==1 || !same(prefix[0].path.slice(1),["event","payload"]) ||
      typeof prefix[0].before!=="string" || subject[0].before!==prefix[0].before ||
      subject[0].after!==prefix[0].after) return;
  const i=Number(prefix[0].path[0]), input=a.inputs[i]?.event;
  const request=e=>e.history.filter(t=>t.instanceId===e.instance)
    .flatMap(t=>t.issued??[]).find(c=>c.attemptId===input?.attemptId);
  const call=request(a);
  if (!call?.readonly || !same(call,request(b)) || !input.kind.startsWith(call.kind+"::")) return;
  const args=Object.entries(call.payload);
  if (args.length!==1 || typeof args[0][1]!=="string" || args[0][1]===input.payload) return;
  return call.kind+"("+args[0][0]+"="+JSON.stringify(args[0][1])+") replied "+
    JSON.stringify(input.payload)+". That value went to "+a.operation+"."+subject[0].path.join(".")+".";
}

export function ticketLines(examples) {
  const a=examples.find(e=>!e.change && e.slot===0);
  const second=examples.find(e=>!e.change && e.slot===1);
  if (!a || !second) return [];
  const lines=[];
  for (const b of examples.filter(e=>e.slot===0 && e.change)) {
    if (b.change.kind==="other-ticket" && a.state.value?.tag && exchanged(a,b,second,b.change.swap)) {
      lines.unshift("In a SQLite test, "+a.writer.claim.kind+" returned ticket 2’s "+b.change.swap.answer.join(".")+
        ". Ticket 1 still got "+a.state.value.tag+" while ticket 2 waited.");
    }
    if (b.change.kind==="reply") lines.push(choice(a,b));
    if (b.change.kind==="subject") lines.push(transfer(a,b));
  }
  return lines.filter(Boolean);
}

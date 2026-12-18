// Evaluate the reported comparisons directly on committed inputs and
// the two SQLite requests. No handler expressions or SMT terms here.
import {checkEarly} from "./early-input-run.mjs";
import {same,wireKey} from "./load.mjs";

export const read=(value,k)=>k.split(".").slice(1).reduce((x,s)=>x?.[wireKey(s)],value);
const number=(value,k)=>{
  const x=read(value,k);
  checkEarly(Number.isSafeInteger(x),"Missing observed correction number");
  return x;
};
const relation=(op,x,y)=>({">":x>y,"<":x<y,">=":x>=y,"<=":x<=y,"=":x===y,distinct:x!==y})[op];
const equal=(actual,expected)=>checkEarly(same(actual,expected),"Changed correction history");

function facts(row,data,yes,inputs) {
  const values=Object.fromEntries(row.fields.map(k=>[k,number(inputs,k)]));
  const test=t=>relation(t.op,values[t.field],data[t.source]);
  const holds=row.conditions.every(test);
  if (row.sufficient) checkEarly(row.sufficient.every(test)===yes,"SQLite contradicts a shorter correction rule");
  checkEarly(yes?row.possible && holds:row.alternative && (!row.exact || !holds),
    "SQLite contradicts a correction condition");
  if (yes) for (const {source,field} of row.sources) {
    const v=values[field];
    const expected=source==="min"?Math.min(v,data.latest):source==="max"?Math.max(v,data.latest):
      source==="reply"?v:data[source];
    checkEarly(data.sent===expected,"Queued value contradicts a correction equation");
  }
  if (yes) for (const fact of row.relations) {
    const {latest,sent}=data,offer=values[fact.field];
    checkEarly((!fact.atMostLatest || sent<=latest) && (!fact.atMostReply || sent<=offer) &&
      (!fact.atLeastLatest || sent>=latest) && (!fact.atLeastReply || sent>=offer) &&
      (!fact.oneOf || sent===latest || sent===offer),"Queued value contradicts a correction comparison");
  }
  return values;
}

export function auditCorrection({operation,sent,choice,rows},{commits,requests,calls}) {
  const ack=calls.length===2,at=commits.length-(ack?2:1);
  const quiet=!ack && requests.length===1;
  checkEarly((at===2 || at===3) && calls.length===(ack?2:1) && (quiet || requests.length===2),
    "Expected corrections between one read and one write");
  const [quote,write]=requests,[queue,...ends]=rows;
  const init=commits[0].input.init;
  checkEarly(init && queue.event.split("::")[0]===quote.kind && quote.readonly===true &&
    (quiet || operation===write.kind && write.readonly===false),"Changed correction operations");
  for (const [i,q] of requests.entries()) {
    const id=i+1,claimed=!i || ack;
    equal([q.attemptId,q.claimGen,q.status],[id,Number(claimed),claimed?"Settled":"Pending"]);
    if (claimed) {
      const {instanceId,boot,atMs,...call}=calls[i];
      equal([instanceId,boot,atMs],["sample",1,0]);
      equal({...call,status:"Settled"},q);
    }
  }
  const [first,second]=[1,2].map(attemptId=>status=>({attemptId,status}));
  const revisions=[];
  for (const [i,c] of commits.entries()) {
    const [d]=c.decisions,x=c.input.event;
    checkEarly(c.decisions.length===1 && !d.ignored && !d.deferred && d.phase===(i?"Step":"Init") &&
      !c.timers.length && !c.inbox.length && !c.emits.length,"Expected one handled input at a time");
    equal([d.atMs,c.input.atMs,d.state,d.event],[0,0,c.state,i?x.kind:"init"]);
    equal(d.queued,!i?[1]:i===at && !quiet?[2]:[]);
    equal(c.attempts,i===0?[first("Pending")]:i<at?[first("Dispatched")]:
      quiet?[first("Settled")]:[first("Settled"),second(i===at?"Pending":"Settled")]);
    if (i && i<at) {
      checkEarly(x.kind===choice.event && x.attemptId==null && x.timerId==null,"Changed correction event");
      const k=choice.key;
      if (k) checkEarly(typeof read(init,k.start)==="string" && read(init,k.start)===read(x.payload,k.id),
        "Expected a matching correction key");
      revisions.push(number(x.payload,choice.input));
    }
    if (i>=at) equal([x.attemptId,x.claimGen],[i===at?1:2,1]);
  }
  const offer=commits[at].input.event,start=number(init,choice.start);
  const data={start,latest:revisions.at(-1),...quiet?{quiet:true,to:commits[at].state.tag}:{sent:number(write.payload,sent)}};
  checkEarly(offer.kind===queue.event && queue.from.includes(commits[at-1].state.tag) &&
    new Set([start,...revisions]).size===at,"Expected a distinct correction and a handled read reply");
  const offered=facts(queue,data,!quiet,offer.payload);
  const result={...data,revisions,offered};
  if (ack) {
    const {state,input:{event:x}}=commits.at(-1);
    const targets=ends.filter(r=>r.event===x.kind && r.from.includes(commits[at].state.tag));
    checkEarly(targets.length && x.kind.split("::")[0]===operation,"Unmatched correction receipt");
    for (const r of targets) result.answer={event:x.kind,to:state.tag,values:facts(r,data,r.terminal===state.tag,x.payload)};
  }
  return result;
}

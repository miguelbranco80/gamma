// A caller ends a job without even issuing a write. Can it see the
// identical public answer after a write actually reached the adapter?
import { sameValue } from "../../../runtime/src/index.ts";
import { requireThat } from "./load.mjs";

const limits = {pairs:48,attempts:96,runs:12};
const end=xs=>xs.at(-1);
const first=t=>t[0];
const last=t=>end(t).event;
const writes=h=>h.calls.filter(c=>!c.readonly);

function caller(p,trace) {
  return Object.hasOwn(p.layout.events,last(trace).kind) && !last(trace).timerId;
}
function reply(p,trace) {
  const event=last(trace);
  const [op,kind]=event.kind.split("::");
  return event.attemptId && p.layout.operations[op]?.mode==="write" &&
    !["TimedOut","Expired","UncertainCrash"].includes(kind);
}

export function terminalPairs(p,seeds) {
  const early=seeds.filter(t=>caller(p,t));
  const late=seeds.filter(t=>reply(p,t));
  if (early.length && late.length) return {early,late};
}

function check(a,b) {
  requireThat(sameValue(first(a.inputs),first(b.inputs)) &&
    end(a.readings).done && end(b.readings).done &&
    sameValue(end(a.readings).views,end(b.readings).views),"Different submissions or public answers");
  const event=last(b.inputs);
  const call=writes(b).find(c=>c.attemptId===event.attemptId && c.kind===event.kind.split("::")[0]);
  requireThat(!a.writesIssued.length && !writes(a).length && call,"Missing handoff contrast");
  for (const h of [a,b]) {
    const input=last(h.inputs);
    requireThat(h.trace.some(s=>!s.deferred && !s.ignored && sameValue(s.input?.event,input)),
      "Expected the final event to be handled");
  }
  return {endEvent:last(a.inputs).kind,reply:event.kind,operation:call.kind,
    answers:end(a.readings).views,withoutWrite:a,withWrite:b};
}

export async function compareTerminals(p,probe,plain,{early,late},{sample,edits,commit}) {
  const gaps=new Set();
  const result={limits,pairs:0,attempts:0,runs:0,scope:"Same submission in two independent SQLite histories. "+
    "One ends on a caller event with no write issued. The other hands off a write and handles an ordinary simulated reply. "+
    "Compare all public versions. The remote effect and desired interpretation are unknown."};
  outer: for (const left of early) for (const right of late) {
    if (!sameValue(first(left),first(right))) continue;
    if (result.pairs>=limits.pairs) { gaps.add("pairs"); break outer; }
    result.pairs++;
    const a=sample(probe,left), b=sample(p,right);
    if (!a || !b) continue;
    const target=end(a).views;
    // Keep the caller's inputs unchanged. Only retry with an edited
    // typed answer on the handoff side and recheck every decision.
    const choices=[right,...edits(p,right,target,end(b).views)];
    for (const choice of choices) {
      if (!sameValue(first(choice),first(left)) || !sameValue(choice.slice(0,-1),right.slice(0,-1))) continue;
      if (result.attempts>=limits.attempts) { gaps.add("attempts"); break outer; }
      result.attempts++;
      const next=sample(probe,choice);
      if (!next || !sameValue(end(next).views,target)) continue;
      if (result.runs+2>limits.runs) { gaps.add("runs"); break outer; }
      try {
        const ordinary=await plain();
        result.runs++;
        const one=await commit(ordinary,structuredClone(left),a);
        result.runs++;
        const two=await commit(ordinary,structuredClone(choice),next);
        result.example=check(one,two);
        break outer;
      } catch (e) { gaps.add(e.message.slice(0,140)); }
    }
  }
  return {...result,gaps:[...gaps]};
}

export function terminalLine(runs,value) {
  const q=runs?.viewAmbiguity?.terminals?.example;
  if (!q) return;
  const answer=Object.keys(q.answers).length===1 ? Object.values(q.answers)[0] : q.answers;
  return "Same submission, same final answer "+value(answer)+". "+q.endEvent+
    " issued no write. The other run handed off "+q.operation+" and got "+q.reply.split("::")[1]+".";
}

// Abstraction of one fresh instance. Track the number of live requests
// per operation. A handoff or reboot changes ownership, never this count.
// On rollback the whole abstract state stutters. A stay consumes only
// the input. An entry retires all prior work before new issues.
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { population } from "./population.mjs";

export const pending = op => "@pending/" + op;
export function increment(r,op,old) {
  const batch = r.sends.filter(s=>s.operation === op).map(s=>
    s.when === "true" ? "1" : "(ite " + s.when + " 1 0)");
  return batch.length ? "(+ " + old + " " + batch.join(" ") + ")" : old;
}

// Count live attempts for one operation. The observer supplies its
// justified number of retirements, including any unhandled prior loss.
// Every entry resets the old generation, even on the same state tag.
export function retainedCount(r,old,take) {
  requireThat(Number.isSafeInteger(take) && take>=0,"Invalid attempt retirement count");
  return r.entered ? "0" : take ? "(- "+old+" "+take+")" : old;
}

// A reply consumed when queued must not consume a newer attempt
// when its handler finally runs. Omit the whole operation if delivery
// and handling can be separated for even one branch.
export function requestLifecycle(plan) {
  const { operations,ignored,deferred } = plan.replySchema;
  requireThat(Array.isArray(deferred),"Missing deferral inventory");
  const remote = new Set(operations.filter(o=>["read","write"].includes(o.mode)).map(o=>o.operation));
  // A suspended task has a local obligation until its nested resumption.
  // The worker owns a queue prefix instead, tracked by the batch observer.
  const local = new Set(operations.filter(o=>plan.exchanges?.task && o.mode === "local").map(o=>o.operation));
  const tracked = new Set([...remote,...local]);
  const later = new Set(deferred.map(([,event])=>event));
  // Ignoring an answer or cancelling a call can lower the real count.
  // The upper bound remains sound for admission. Never advertise exact
  // pending observations where this projection forgets a retirement.
  const exact = !plan.handlers.some(h=>h.ambient.cancel !== null) &&
    !ignored.length && ![...later].some(event=>event.includes("::"));
  const replies = new Map();
  for (const {operation:op,tags} of operations) {
    if (!tracked.has(op) || [...later].some(e=>e.startsWith(op+"::"))) continue;
    for (const tag of tags) replies.set(op+"::"+tag,op);
  }
  return {remote,local,tracked,later,exact,replies,retiring:h=>replies.get(h.event)};
}

export function world(plan) {
  const {remote,local,tracked,later,exact,replies,retiring}=requestLifecycle(plan);
  const timers = new Map(plan.timers.map(t=>[t.state,t.event]));
  const fired = h => timers.get(h.from) === h.event && !later.has(h.event) && !plan.callers.includes(h.event);
  const registers = {};
  for (const op of tracked) registers[pending(op)] = { type:"Int",initial:"0" };
  // A deferred input can be handled in the transaction that entered
  // its new state. Remember the clock without constraining any caller.
  if (later.size) registers["@sample"] = { type:"Instant" };
  if (timers.size) registers["@armed"] = { type:"Bool",initial:"false" };

  function enabled(h,pre) {
    const tests = [];
    if (replies.has(h.event)) tests.push("(> "+pre[pending(replies.get(h.event))]+" 0)");
    if (fired(h)) tests.push(pre["@armed"]);
    return and(tests);
  }
  function retained({h,r},pre,op) {
    const old = pre[pending(op)];
    return retainedCount(r,old,Number(retiring(h)===op));
  }
  function move(edge,pre) {
    const {h,r} = edge, updates = {};
    for (const op of tracked)
      updates[pending(op)] = increment(r,op,retained(edge,pre,op));
    if (later.size) updates["@sample"] = h.vars.now;
    if (timers.size) updates["@armed"] = r.entered ? String(timers.has(r.to)) :
      fired(h) ? "false" : pre["@armed"];
    return updates;
  }
  const closure = exact ? population(plan,tracked,replies) : undefined;
  function facts(state) {
    const guesses = closure?.fact(state.tag,pending) ?? [];
    for (const op of tracked) {
      const a = pending(op);
      guesses.push({a,op:">=",b:0},{a,op:"<=",b:1},{a,op:"==",b:0},{a,op:"==",b:1});
    }
    if (timers.size) for (const b of [true,false]) guesses.push({a:"@armed",op:"==",b});
    return guesses;
  }
  return { registers,enabled,move,facts,retiring,retained,exact,remote,local,tracked,capacities:closure?.capacities };
}

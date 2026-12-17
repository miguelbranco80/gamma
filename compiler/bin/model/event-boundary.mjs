// A statement about one decision that belongs to a committed transaction.
// Neither entering the next state nor queuing a command promises that
// it will still be present after all replays in the same transaction.
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

export function eventBoundary({machine:m,layout,checks,info},assigned=false) {
  const deferred=[...new Set(Object.values(m.source.states).flatMap(s=>s.defer))].sort();
  const rules=layout.rules??[];
  const emits=Object.values(layout.operations).some(s=>s.mode==="emit");
  requireThat(deferred.every(k=>m.inputs.events.has(k)!==m.inputs.timers.has(k)),
    "Only deferred caller inputs and alarms");
  requireThat(!!m.protocol.guarded===!!rules.length && (!rules.length ||
    info.ignoredEnforcements===0 && typeof checks?.incoming==="function" &&
    typeof m.protocol.decision==="function" && typeof m.protocol.exchange==="function" &&
    rules.every(r=>(!r.from || assigned && m.local?.role==="writer" && r.from===m.local.operation) &&
      (layout.operations[r.operation] || assigned && m.local?.role==="writer" && r.reply && r.operation===m.local.operation)) &&
    same(checks?.rows.map(r=>[r.name,r.operation,r.line,r.reply]),
      rules.map(r=>[r.name,r.operation,r.line,r.reply]))),"Missing executable guard coverage");
  if (deferred.length || rules.length || emits)
    return {boundary:{deferred,guarded:!!rules.length,emits}};
  return {};
}

// A handler can receive an earlier firing even when its own state
// arms a timer of the same name. Only the latter has a local delay.
export function alarmSources(timers,states,h) {
  const declarations=timers.filter(t=>t.event===h.event);
  const local=declarations.find(t=>t.state===h.from);
  const deferredFrom=declarations.filter(t=>states[t.state].defer.includes(t.event))
    .map(({state,delayMs})=>({state,delayMs}));
  requireThat(local || deferredFrom.length,"No source defers this alarm");
  return {...(local ? {delayMs:local.delayMs} : {outside:true}),
    ...deferredFrom.length && {deferredFrom}};
}

// A due alarm may be dispatched much later. Move only its dispatch
// clock, keeping the actual due timer and its original payload intact.
export function* alarmSamples(inputs,h,vars,limit) {
  for (const input of inputs) {
    yield input;
    if (!vars) continue;
    const tried=new Set();
    for (const [key,type] of Object.entries(h.shape)) {
      if (type!=="Instant" || !/^(start|saved)(\.|$)/.test(key)) continue;
      const atMs=observed(vars,key);
      if (Number.isSafeInteger(atMs) && input.atMs<atMs && atMs<=limit && !tried.has(atMs)) {
        yield {...input,atMs};
        tried.add(atMs);
      }
    }
  }
}

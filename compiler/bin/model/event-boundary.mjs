// A statement about one decision that belongs to a committed transaction.
// Neither entering the next state nor queuing a command promises that
// it will still be present after all replays in the same transaction.
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

export function eventBoundary({machine:m,layout,checks,info}) {
  const deferred=[...new Set(Object.values(m.source.states).flatMap(s=>s.defer))].sort();
  const rules=layout.rules??[];
  const emits=Object.values(layout.operations).some(s=>s.mode==="emit");
  requireThat(deferred.every(k=>m.inputs.events.has(k)),"Only deferred caller inputs");
  requireThat(!!m.protocol.guarded===!!rules.length && (!rules.length ||
    info.ignoredEnforcements===0 && typeof checks?.incoming==="function" &&
    typeof m.protocol.decision==="function" && typeof m.protocol.exchange==="function" &&
    rules.every(r=>!r.from && layout.operations[r.operation]) &&
    same(checks?.rows.map(r=>[r.name,r.operation,r.line,r.reply]),
      rules.map(r=>[r.name,r.operation,r.line,r.reply]))),"Missing executable guard coverage");
  if (deferred.length || rules.length || emits)
    return {boundary:{deferred,guarded:!!rules.length,emits}};
  return {};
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

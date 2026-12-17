// If a buffered caller can run, the exit theorem stops at the remote
// decision. Keep every destination reachable by caller replay visible.
import {DeferredCommit,replyBoundary,replayClosure} from "./reply-fifo.mjs";

export function remoteBoundary(plan,p,h) {
  try { return replyBoundary(plan,p,h.from,[h]); }
  catch (e) {
    if (!(e instanceof DeferredCommit)) throw e;
    const fifo=replayClosure(plan,p,h.from,[h]), [event]=fifo.possible;
    // Stress order with two distinguishable caller payloads. A unit
    // event cannot expose their order after SQLite removes caller IDs.
    if (fifo.possible.length!==1 || !p.machine.inputs.events.has(event) || p.layout.events[event]==null) throw e;
    // In these trials only a later entry may retire a just-issued
    // request. A stay with explicit cancellation needs a separate check.
    const reached=new Set(fifo.closure.flatMap(x=>x.states));
    if (plan.handlers.some(k=>k.event===event && reached.has(k.from) && k.ambient.cancel)) throw e;
    for (const entry of fifo.closure) {
      const caller=plan.handlers.find(k=>k.from===entry.from && k.event===event);
      if (caller?.routes.some(r=>r.to===entry.from)) entry.repeat=true;
    }
    return {...fifo,decision:true};
  }
}

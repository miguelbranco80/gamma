// If a buffered caller can run, the exit theorem stops at the remote
// decision. Keep every destination reachable by caller replay visible.
import {mixedInventory} from "./remote-mixed.mjs";
import {DeferredCommit,replyBoundary,replayClosure} from "./reply-fifo.mjs";

export function remoteBoundary(plan,p,h) {
  try { return replyBoundary(plan,p,h.from,[h]); }
  catch (e) {
    if (!(e instanceof DeferredCommit)) throw e;
    const fifo=replayClosure(plan,p,h.from,[h]), {possible}=fifo;
    // Stress order with two distinguishable caller payloads. A unit
    // event cannot expose their order after SQLite removes caller IDs.
    if (possible.length>2 || possible.some(k=>!p.machine.inputs.events.has(k) || p.layout.events[k]==null)) throw e;
    if (possible.length===2) return {...fifo,decision:true,mixed:mixedInventory(plan,p,fifo)};
    const [event]=possible;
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

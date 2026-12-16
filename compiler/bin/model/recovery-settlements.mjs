// Replay attribution without matching by field name, reply order or
// payload. Each SQLite checkpoint records the ordered rows newly settled
// at commits. An adapter can return a reply whose row was cancelled.
import { sameValue } from "../../../runtime/src/index.ts";
import { requireThat } from "./load.mjs";

export function validateSettlements({ cases, local }) {
  function inspect(steps, image) {
    const calls = new Map(), seen = new Set();
    let n = 0;
    requireThat(Array.isArray(image.settled), "Missing SQLite settlement history");
    for (const t of steps) {
      const id = t.instanceId ?? "sample";
      const claim = x=>JSON.stringify([id,x.attemptId,x.claimGen]);
      if (t.phase || t.send) {
        const owner = id==="sample" ? local?.task.program : local?.writer.program;
        requireThat(t.machine===owner && (local ? typeof t.instanceId==="string" : id==="sample"),
          "Different participant in the settlement history");
      }
      if (t.send) {
        requireThat(!calls.has(claim(t)), "Repeated adapter claim");
        calls.set(claim(t),t);
      }
      const port = local && t.machine===local.task.program && t.event===local.reply;
      if (!t.event?.includes("::") || port) {
        requireThat(!t.replyTo, "Unexpected remote attribution");
        continue;
      }
      const s = image.settled[n++], r = t.replyTo;
      const key = JSON.stringify([id,r?.attemptId]);
      const [kind, tag] = t.event.split("::");
      requireThat(t.phase==="Step" && t.deferred===false && s && s.instanceId===id && s.kind===kind &&
        Number.isSafeInteger(s.attemptId) && s.attemptId>0 && s.attemptId===r?.attemptId &&
        Number.isSafeInteger(s.claimGen) && s.claimGen>0 && s.claimGen===r.claimGen && !seen.has(key),
        "Recorded reply does not match the SQLite settlement");
      seen.add(key);
      if (tag==="Expired" || tag==="UncertainCrash") {
        requireThat(t.answer===undefined,"Runner event has an adapter answer");
        continue;
      }
      const c = calls.get(claim(r));
      requireThat(c && c.machine===t.machine && c.send===kind && c.reply?.tag===tag &&
        sameValue(c.reply.value,t.answer), "Settled reply does not match the adapter answer");
    }
    requireThat(n===image.settled.length, "Missing reply for a SQLite settlement");
    for (const row of image.work) requireThat(!seen.has(JSON.stringify([row.instanceId??"sample",row.attemptId])),
      "A settled request is still in the active outbox");
  }
  for (const c of cases) {
    inspect(c.prefix,c.saved);
    for (const o of c.recovery.outcomes) inspect([...c.prefix,...o.trace],o);
  }
}

// Observe the actual group handed back to the pump, including reservations
// skipped before adapter entry. The same hooks serve single and paired runs.
import { SqliteGammaStore } from "../../../runtime/src/index.ts";

export function measuredStore(claims,outbox) {
  return class extends SqliteGammaStore {
    constructor(options) {
      super(options);
      try { outbox?.attach(this); }
      catch (e) { super.close(); throw e; }
    }
    claimPendingOutbox(...args) {
      const group = super.claimPendingOutbox(...args);
      claims.push(...structuredClone(group));
      if (group.length) outbox?.claim(group,args[1]);
      return group;
    }
    resetAbandonedReadonlyToPending(id,attemptId,claimGen,now) {
      const ok = super.resetAbandonedReadonlyToPending(id,attemptId,claimGen,now);
      if (ok) outbox?.reset(id,attemptId,claimGen,now);
      return ok;
    }
    close() {
      try { outbox?.detach(); } finally { super.close(); }
    }
  };
}

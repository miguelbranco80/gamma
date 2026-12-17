// Compare every command issued along a single scripted history, including
// earlier attempts, retired siblings and work still waiting for dispatch.
import { sameValue as same } from "../../../runtime/src/index.ts";

export class RequestMismatch extends Error {}
function check(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

const command = ({ attemptId, kind, payload, readonly, timeoutMs, safeUntilMs }) =>
  ({ attemptId, kind, payload: payload ?? null, readonly: !!readonly, timeoutMs, safeUntilMs: safeUntilMs ?? null });

// Include the owner revision and all receipts when checking that a
// retired claim had no durable effect.
export function snapshot(run) {
  return ["envelopes","outbox","timers","deferred_inbox","consumed_events","machine_owners"].map(table=>
    run.store.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
}

export function outbox(run) {
  return run.store.db.prepare(`SELECT attempt_id AS attemptId, kind, payload_json, readonly,
      timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs, status, claim_gen AS claimGen
    FROM outbox ORDER BY attempt_id`).all().map(({ payload_json, readonly, ...r }) =>
      ({ ...r, readonly: [0,1].includes(readonly) ? !!readonly : null, payload: JSON.parse(payload_json) }));
}

export function checkCommands(run,expected,step,id="sample") {
  expected.push(...step.queued.flat().map(command));
  const rows = outbox(run);
  check(rows.every(r=>typeof r.readonly==="boolean") && same(rows.map(command),expected),
    "SQLite queue differs from generated requests");
  const issued = new Map(rows.map(c=>[c.attemptId,c]));
  // These callers use a single worker boot and never re-claim a read.
  function verify(group,message) {
    const seen = new Set();
    for (const call of group) {
      const row = issued.get(call.attemptId);
      check(row && !seen.has(call.attemptId) && row.claimGen===1 && call.claimGen===1 &&
        call.instanceId===id && row.readonly===call.readonly && same(row.payload,call.payload) &&
        call.safeUntilMs===row.safeUntilMs && same(command(call),command(row)),message);
      seen.add(call.attemptId);
    }
    return seen;
  }
  const claimed = verify(run.claims,"Claim differs from issued command");
  check(rows.every(r=>r.claimGen===Number(claimed.has(r.attemptId))),"Missing claim in scripted history");
  verify(run.calls,"Adapter request differs from issued command");
  return rows;
}

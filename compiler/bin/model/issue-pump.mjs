// Only one live request and no competing due timer. Advance the real
// runner to the saved date or pump immediately if the cutoff has passed.
// This trial neither manufactures a reply nor resolves a held adapter call.
import { same,wireKey } from "./load.mjs";

export function pumpTime({ rows,state,atMs,trace },row,bounds) {
  if (rows.length !== 1 || rows[0].claimedAtMs !== undefined) return;
  const { safeUntilMs } = rows[0];
  if (atMs >= safeUntilMs) return { atMs };
  for (const { left,right } of row.relations) if (left === "safe_until") {
    const saved = right.split(".").slice(1).reduce((o,k) => o[wireKey(k)],state.value);
    if (atMs <= saved && saved < safeUntilMs && saved-trace[0].atMs <= bounds.elapsedMs)
      return { atMs:saved,field:right };
  }
}

export async function pumpIssue(run,command,test) {
  const { store,calls } = run;
  const { atMs } = test;
  const { kind,attemptId,safeUntilMs,timeoutMs,readonly,payload } = command;
  const live = store.db.prepare("SELECT * FROM outbox WHERE instance_id='sample' AND status IN ('Pending','Dispatched')").all();
  const lease = atMs + store.leaseDurationMs;
  if (live.length !== 1 || store.findDueTimers("sample",atMs).length || !Number.isSafeInteger(lease)) return;
  const [before] = live;
  const start = calls.length;
  const steps = await run.pumpAt(atMs);
  const after = store.db.prepare("SELECT * FROM outbox WHERE instance_id='sample' AND attempt_id=?").get(attemptId);
  const expired = atMs >= safeUntilMs;
  const actual = calls.slice(start);
  const claim = { instanceId:"sample",attemptId,claimGen:1,kind,readonly,timeoutMs,safeUntilMs,payload,atMs };
  const expected = { ...before,status:expired ? "Settled" : "Dispatched",claim_gen:1,boot_id:store.bootId,lease_until_ms:lease };
  // A settled row alone cannot tell us which reply the request got.
  // Require its committed Expired event and the absence of a handoff.
  const witnessed = expired ? actual.length === 0 && steps[0]?.phase === "Step" &&
      steps[0].event === kind + "::Expired" && steps[0].atMs === atMs :
    !steps.length && same(actual,[claim]) && store.ownsClaim(claim);
  if (!witnessed || before.status !== "Pending" || before.claim_gen !== 0 || before.attempt_id !== attemptId ||
      before.kind !== kind || before.safe_until_ms !== safeUntilMs || !same(JSON.parse(before.payload_json),payload) ||
      before.timeout_ms !== timeoutMs || before.readonly !== Number(readonly) || !same({ ...after },expected))
    return { disagreement:{ test,command,before,after,actual,steps } };
  return { ...test,attemptId,claimGen:1,status:expired ? "expired" : "adapter" };
}

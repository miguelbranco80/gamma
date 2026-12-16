// A whole group is claimed together, but the managed client starts
// each deadline at its own handoff. A short synchronous setup in an
// earlier adapter lets a timeout precede an otherwise equal deadline.
import { requireThat, same } from "./load.mjs";

export const setupMs = 2;

export function eligible(row) {
  return row.source === "reply" && row.operation !== row.request &&
    !/::(TimedOut|UncertainCrash|Expired)$/.test(row.event);
}

export async function retryBeforeReply(run,row,sample) {
  const inputs = sample.inputs.slice(0,sample.anchor);
  const answer = sample.inputs[sample.anchor].event;
  const { db } = run.store, id = sample.write.instanceId;
  const live = db.prepare("SELECT * FROM outbox WHERE instance_id=? AND status IN ('Pending','Dispatched') ORDER BY attempt_id");
  const all = () => live.all(id);
  const calls = [];
  const timeout = c => c.atMs + c.timeoutMs;
  const reserved = (c,r) => r.status === "Dispatched" && r.kind === c.kind && r.attempt_id === c.attemptId &&
    r.claim_gen === c.claimGen && r.timeout_ms === c.timeoutMs && r.safe_until_ms === c.safeUntilMs &&
    !!r.readonly === c.readonly && c.instanceId === id && same(JSON.parse(r.payload_json),c.payload);

  for (const input of inputs) {
    const {steps} = await run.step(input);
    if (steps[0]?.event !== (input.event?.kind ?? "init")) return;
  }
  if (run.state().tag !== row.receivedIn) return;
  const pending = all();
  if (pending.length !== 2 || pending.some(r => r.status !== "Pending") ||
      !pending.some(r => r.kind === row.operation) ||
      !pending.some(r => r.kind === row.request && r.attempt_id === answer.attemptId)) return;

  const start = run.calls.length;
  await run.claim([answer],setupMs);
  calls.push(...run.calls.slice(start));
  const stored = all();
  if (calls.length !== 2 || stored.length !== 2 || !calls.every((c,i) => reserved(c,stored[i]))) return;
  let request = calls.find(c => c.kind === row.request);
  const sibling = calls.find(c => c.kind === row.operation);
  if (!request || !sibling || sibling.readonly || request.attemptId !== answer.attemptId ||
      !same(request.payload,sample.request.payload)) return;

  async function expire(c) {
    const input = {atMs:timeout(c),event:{kind:c.kind+"::TimedOut",attemptId:c.attemptId,claimGen:c.claimGen}};
    const {steps} = await run.step(input);
    requireThat(steps.length === 1 && !steps[0].ignored && !steps[0].deferred && steps[0].event === input.event.kind,
      "Expected one handled sibling timeout");
    inputs.push(input);
  }

  if (timeout(request) === timeout(sibling)) return;
  if (timeout(request) < timeout(sibling)) {
    // A different pump may claim a fresh retry while an older sibling
    // remains in the adapter. Never dispatch that retry as a caller input.
    await expire(request);
    const before = all(), waiting = before.find(r => r.status === "Pending");
    if (before.length !== 2 || !before.some(r=>reserved(sibling,r)) || !waiting ||
        waiting.kind !== request.kind || waiting.attempt_id <= Math.max(request.attemptId,sibling.attemptId)) return;
    const at = run.calls.length;
    await run.claim([{kind:row.request,attemptId:waiting.attempt_id,claimGen:waiting.claim_gen+1}]);
    request = run.calls[at];
    if (!request || run.calls.length !== at+1 || !all().some(r=>reserved(request,r)) ||
        !same(request.payload,sample.request.payload)) return;
    calls.push(request);
  }
  const atMs = timeout(sibling)+1;
  if (atMs >= timeout(request)) return;
  await expire(sibling);
  const after = all();
  const retry = after.find(r=>r.status === "Pending");
  if (after.length !== 2 || !after.some(r=>reserved(request,r)) || retry?.kind !== sibling.kind ||
      retry.attempt_id <= Math.max(...calls.map(c=>c.attemptId))) return;
  inputs.push({atMs,event:{...answer,attemptId:request.attemptId,claimGen:request.claimGen}});
  return {inputs,request,timing:{setupMs,calls,retry:retry.attempt_id}};
}

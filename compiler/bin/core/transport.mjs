// Measure actual reservations and actual adapter entries independently
// of decision outcomes. A failed reply can leave both observations.
import { requireThat,same } from "../model/load.mjs";
import { checkOutbox } from "./outbox.mjs";

export function workerLog(store,{claims,calls,outbox},id="sample") {
  const own = xs=>xs.filter(c=>c.instanceId === id);
  const rows = store.db.prepare("SELECT attempt_id AS attemptId, claim_gen AS claimGen, status "+
    "FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id).map(r=>({...r}));
  return {id,rows,claims:own(claims),calls:own(calls),changes:outbox.forInstance(id)};
}

// Relate a fresh instance's reopened rows to the earlier command
// arguments, returned claims and committed reply events. A worker can
// decline a handoff or settle without one. Only reads can be reclaimed.
export function account(run,layout) {
  const {id,rows,claims,calls} = run.transport;
  const commands = run.checkpoints.at(-1).commands;
  const profiles = new Map(), pending = [];
  const attempts = new Map();
  requireThat(run.reopened && rows.length === commands.length,"Incomplete worker evidence");
  for (const [i,row] of rows.entries()) {
    const command = commands[i], key = command.kind, mode = layout.operations[key]?.mode;
    const n = profiles.get(key) ?? {operation:key,mode,issued:0,claims:0,calls:0,settlements:0};
    profiles.set(key,n);
    requireThat(["read","write"].includes(mode) && command.readonly === (mode === "read"),
      "Different read or write mode at issue for "+key);
    requireThat(command.attemptId === row.attemptId && Number.isSafeInteger(row.attemptId) &&
      row.attemptId > (rows[i-1]?.attemptId ?? 0) && Number.isSafeInteger(row.claimGen) && row.claimGen >= 0,
      "Different saved request identity");
    requireThat(["Pending","Dispatched","Cancelled","Settled"].includes(row.status),"Unknown saved request status");
    if (mode === "write") requireThat(row.claimGen <= 1 && !(row.status === "Pending" && row.claimGen),
      "Write returned to the claim queue");
    if (["Settled","Dispatched"].includes(row.status)) requireThat(row.claimGen > 0,"Unclaimed delivery");
    if (["Pending","Dispatched"].includes(row.status)) pending.push(row.attemptId);
    attempts.set(row.attemptId,{row,n,command,gen:0,invoked:new Set()});
    n.issued++;
  }
  requireThat(same(pending,run.checkpoints.at(-1).pendingIds),"Different pending requests after reopen");
  function checked(item) {
    const {claimGen,instanceId,atMs,boot,...body} = item;
    const a = attempts.get(item.attemptId);
    requireThat(instanceId === id && a && same(body,a.command),"Claim differs from committed command");
    return a;
  }
  for (const claim of claims) {
    const a = checked(claim);
    requireThat(claim.claimGen === ++a.gen,"Skipped or repeated generation");
    a.n.claims++;
  }
  for (const call of calls) {
    const a = checked(call), gen = call.claimGen;
    requireThat(Number.isSafeInteger(gen) && gen > 0 && gen <= a.gen && !a.invoked.has(gen),
      "Handoff without a distinct claim");
    if (call.atMs !== undefined && call.safeUntilMs !== null)
      requireThat(call.atMs < call.safeUntilMs,"Handoff after the saved cutoff");
    a.invoked.add(gen);
    a.n.calls++;
  }
  for (const step of run.history) {
    const e = step.input.event;
    if (step.rolledBack || e?.attemptId === undefined) continue;
    const a = attempts.get(e.attemptId);
    requireThat(a && !a.settled && a.row.status === "Settled" &&
      a.gen === e.claimGen && a.command.kind === e.kind.split("::")[0],"Reply did not retire its current claim");
    const called = a.invoked.has(e.claimGen);
    if (e.kind.endsWith("::Expired"))
      requireThat(!called && a.command.safeUntilMs !== null && e.payload?.at >= a.command.safeUntilMs,
        "Wrong expiry at handoff");
    else requireThat(called || !a.command.readonly && e.kind.endsWith("::UncertainCrash"),
      "External answer without a handoff");
    a.settled = true;
    a.n.settlements++;
  }
  for (const a of attempts.values()) {
    requireThat(a.row.claimGen === a.gen && (a.row.status === "Settled") === !!a.settled,
      "Unaccounted claim or retirement");
  }
  checkOutbox(run);
  return [...profiles.values()];
}

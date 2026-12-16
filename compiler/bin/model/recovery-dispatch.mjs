// A decision can compute different deadlines on every retry. Capture the
// primitive values *before* persistence. After a kill, the independent
// checkpoint trace still contains the original decision for each claim.
import { requireThat, same } from "./load.mjs";

const key = (id, attempt) => JSON.stringify([id, attempt]);

export function dispatchAudit(restart, caller, clock) {
  const issued = new Map(), pending = new Map();
  const settled = new Map((restart?.saved.settled ?? []).map(s=>[key(s.instanceId,s.attemptId),s]));
  let failure, altered;

  const copy = value => JSON.parse(JSON.stringify(value ?? null));

  function remember(id, commands) {
    for (const cmd of commands) {
      const k = key(id, cmd.attemptId);
      requireThat(!issued.has(k), "Duplicate issued attempt " + k);
      issued.set(k, cmd);
    }
  }
  for (const t of restart?.trace ?? []) if (t.issued) remember(t.instanceId ?? caller, t.issued);

  // Local reply processing can nest a caller commit inside a Writer
  // decision. FIFO pairing is per machine and skips deferred decisions.
  function observe(p) {
    const m = p.machine, decisions = [];
    pending.set(m.name, decisions);
    function capture(at, event, result) {
      requireThat(at === clock(), "Generated decision used a different clock");
      if (!result.deferred) decisions.push({
        at, event: event?.kind ?? "Init", state: result.nextState.tag,
        localReplies: m.local?.role === "writer" ? (result.transfers ?? []).filter(t => t.kind === "reply").length : undefined,
        replyTo: event?.attemptId === undefined ? undefined : { attemptId:event.attemptId, claimGen:event.claimGen },
        answer: event?.attemptId && event.payload !== undefined ? copy(event.payload) : undefined,
        expiry: event?.attemptId && event.kind.endsWith("::Expired") ? event : undefined,
        // Keep the data as it crosses the decision boundary. The store can
        // subsequently mutate its input. JSON is the durable value domain.
        calls: (result.transfers ?? []).filter(t => t.kind === "call").map(t => ({
          operation:t.operation, attemptId:t.attemptId, subject:copy(t.subject),
        })),
        commands: result.outboxCmds.map(({ kind, attemptId, readonly, timeoutMs, safeUntilMs, payload }) =>
          ({ kind, attemptId, readonly, timeoutMs, safeUntilMs: safeUntilMs ?? null, payload:copy(payload) })),
      });
      return result;
    }
    return { ...p, machine: { ...m,
      init(...args) { return capture(args[2], undefined, m.init(...args)); },
      step(...args) { return capture(args[3], args[1], m.step(...args)); },
    } };
  }

  function committed(machine, id, at, step, db) {
    if (step.deferred) return;
    const d = pending.get(machine.name).shift();
    requireThat(d && d.at === at && d.event === step.event && d.state === step.state,
      "Committed trace disagrees with the generated decision");
    if (d.replyTo) {
      // Read the newly settled row independently of the delivered ID.
      // One remote event retires one request. Nested local commits have
      // distinct instances, and the pump serializes SQLite transactions.
      const rows = db.prepare(`SELECT instance_id AS instanceId, attempt_id AS attemptId, claim_gen AS claimGen, kind
        FROM outbox WHERE instance_id=? AND status='Settled'`).all(id)
        .filter(r=>!settled.has(key(id,r.attemptId)));
      const s = rows[0];
      requireThat(rows.length===1 && s.kind===step.event.split("::")[0] &&
        s.attemptId===d.replyTo.attemptId && s.claimGen===d.replyTo.claimGen,
        "Delivered reply disagrees with the new SQLite settlement");
      settled.set(key(id,s.attemptId),{...s});
      step.replyTo = d.replyTo;
      if (d.answer !== undefined && !d.expiry && !d.event.endsWith("::UncertainCrash")) step.answer = d.answer;
    }
    if (d.localReplies !== undefined) step.localReplies = d.localReplies;
    if (d.expiry) {
      const cmd = issued.get(key(id, d.expiry.attemptId));
      requireThat(cmd && step.event === cmd.kind + "::Expired" && cmd.safeUntilMs !== null &&
        at >= cmd.safeUntilMs && d.expiry.payload?.at === at, "Early or invalid expiry for " + step.event);
    }
    if (d.calls.length) step.calls = d.calls;
    if (d.commands.length) {
      remember(id, d.commands);
      step.issued = d.commands;
    }
  }

  function compare(where, row, cmd) {
    const request = row.instanceId + " #" + row.attemptId;
    requireThat(cmd, "No generated request for " + where + " " + request);
    for (const field of ["kind", "readonly", "timeoutMs", "safeUntilMs"]) {
      if (cmd[field] !== row[field]) throw Error(where + " " + cmd.kind + " " + request + " changed " +
        field + " from " + cmd[field] + " to " + String(row[field]));
    }
  }

  // Include settled and cancelled attempts. A pump can create and
  // consume a request before the next public checkpoint.
  function check(db, claim) {
    // Store observers cannot throw across a commit. Surface any failure
    // here, outside the callback, before crediting the sampled history.
    if (failure) throw failure;
    requireThat([...pending.values()].every(q => !q.length), "Missing committed decision trace");
    const rows = db.prepare(`SELECT instance_id AS instanceId, attempt_id AS attemptId,
      kind, readonly, payload_json AS body, timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs, claim_gen AS claimGen, status
      FROM outbox`).all();
    requireThat(rows.length === issued.size, "Saved outbox and generated attempt counts differ");
    for (const row of rows) {
      requireThat(row.readonly === 0 || row.readonly === 1, "Invalid stored dispatch mode");
      const cmd = issued.get(key(row.instanceId, row.attemptId));
      compare("Outbox", { ...row, readonly: row.readonly === 1 }, cmd);
      const s = settled.get(key(row.instanceId,row.attemptId));
      requireThat(row.status==="Settled" ? s?.claimGen===row.claimGen && s.kind===row.kind : !s,
        "Changed or unattributed SQLite settlement");
      const payload = JSON.parse(row.body);
      if (!same(payload,cmd.payload)) altered ??= { instanceId:row.instanceId, attemptId:row.attemptId,
        kind:row.kind, status:row.status, expected:cmd.payload, actual:payload };
    }
    if (!claim) return;
    const cmd = issued.get(key(claim.instanceId, claim.attemptId));
    compare("Adapter", claim, cmd);
    const row = rows.find(r => r.instanceId === claim.instanceId && r.attemptId === claim.attemptId);
    requireThat(row?.status === "Dispatched" && row.claimGen === claim.claimGen && claim.claimGen > 0,
      "Adapter received a stale or unclaimed attempt for " + cmd.kind);
    requireThat(cmd.safeUntilMs === null || clock() < cmd.safeUntilMs,
      "Adapter received " + cmd.kind + " at or after its dispatch cutoff");
  }
  return { observe, committed, check, settlements:()=>[...settled.values()],
    changedBody:() => altered, failed(error) { failure ??= error; } };
}

// Count distinct participant routes in recorded paths. The worker can
// die after receiving a claim but before appending its adapter trace.
export function dispatchSummary(cases) {
  const stored = new Set(), adapter = new Set(), cutoffs = new Set();
  const name = (p, kind) => p.machine ? p.machine + "/" + kind : kind;
  for (const c of cases) {
    if (c.interrupted) adapter.add(name(c, c.interrupted.kind));
    for (const trace of [c.prefix, ...c.recovery.outcomes.map(o => o.trace)]) for (const t of trace) {
      if (t.send) adapter.add(name(t, t.send));
      for (const cmd of t.issued ?? []) {
        stored.add(name(t, cmd.kind));
        if (cmd.safeUntilMs !== null) cutoffs.add(name(t, cmd.kind));
      }
    }
  }
  return {
    status: stored.size ? "sampled" : "unobserved",
    outbox: [...stored], withCutoff: [...cutoffs], adapter: [...adapter],
    scope: "Compare generated command settings with sampled outbox rows and adapter calls by instance and attempt.",
    limits: "Checks the configured timeout and absolute cutoff. No elapsed network time, live upgrade or protection of production data.",
  };
}

// Fresh, ordinary builds. Only the adapter answers are synthetic. The
// runner claims each new request and dispatches its own correlated reply.
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { hash, requireThat, same } from "./load.mjs";
import { bind, Unsupported } from "./recover-local.mjs";
import { program } from "./upgrade-store.mjs";
import { batchReplay } from "./writer-batch.mjs";

const defaultCaller = "sample";
const frontier = new Error("Stop before answering the new write");
const claimFor = (cmd, id) => ({ ...cmd, instanceId: id, claimGen: 1, safeUntilMs: cmd.safeUntilMs ?? null });

export async function ordinary(compiler, p) {
  const fresh = (source, digest) => program(compiler, source.file, { layout: source.layout, info: { digest } });
  const task = await fresh(p, p.local?.task.compiled ?? p.digest);
  const writer = p.writer && await fresh(p.writer, p.writer.digest);
  return { ...task, writer, local: p.local };
}

// A full image of *live* SQLite state, including private state, exact
// deadlines, queue generations and all peer rows. Keep the actual numeric
// counters and history separate. Never normalize IDs inside user data.
export function repetitionImage(db, id, now, paired) {
  const rows = name => db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all();
  const live = { now, envelopes: rows("envelopes"), outbox: [] };
  const own = live.envelopes.find(row => row.id === id);
  const counters = { version: own.ver, next: own.next_attempt_id };
  // The store repeats the revision inside explicit ignore metadata.
  // Compare its binding before removing that second copy of the counter.
  if (own.ignored_json && own.ignored_json !== "[]") {
    const meta = JSON.parse(own.ignored_json);
    requireThat(Array.isArray(meta) && meta.length === 5 && meta[0] === id &&
      meta[1] === own.schema_ver && meta[2] === own.ver && meta[3] === JSON.parse(own.state_json).tag &&
      Array.isArray(meta[4]) && meta[4].every(x => typeof x === "string"), "Inconsistent saved ignore metadata");
    meta[2] = null;
    own.ignored_json = JSON.stringify(meta);
  }
  delete own.ver;
  delete own.next_attempt_id;
  const history = [];
  for (const row of rows("outbox")) {
    if (row.instance_id === id && row.status === "Settled") { history.push(row); continue; }
    if (row.instance_id === id && row.status === "Pending") {
      requireThat(counters.attemptId === undefined, "Multiple pending attempts at a repeat boundary");
      counters.attemptId = row.attempt_id;
      delete row.attempt_id;
    }
    live.outbox.push(row);
  }
  const tables = ["machine_owners", "runtime_requirements", "consumed_events", "timers", "deferred_inbox",
    "sqlite_sequence", ...(paired ? ["local_binding", "local_calls"] : [])];
  const found = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  requireThat(same(found.sort(), ["envelopes", "outbox", ...tables].sort()), "Unexpected durable table");
  for (const table of tables) live[table] = rows(table);
  return { live, history, counters };
}

function check(db, machine, id, frame, version, local, batchCaller = false, caller = defaultCaller) {
  const saved = db.prepare("SELECT * FROM envelopes WHERE id=?").get(id);
  requireThat(saved?.schema_ver === machine.version && saved.is_terminal === Number(batchCaller && machine.terminalTags.has(frame.state.tag)) &&
    saved.ver === version && saved.next_attempt_id === frame.next &&
    same(JSON.parse(saved.context_json), frame.context) && same(JSON.parse(saved.state_json), frame.state),
    "Saved context, private state or counters disagree with the decision");
  const pending = db.prepare(`SELECT * FROM outbox WHERE instance_id=? AND status <> 'Settled' ORDER BY attempt_id`)
    .all(id).map(row => ({ ...row, payload_json: JSON.parse(row.payload_json) }));
  requireThat(same(pending, frame.pending.map(cmd => ({
    instance_id: id, status: "Pending", attempt_id: cmd.attemptId, claim_gen: 0,
    kind: cmd.kind, payload_json: cmd.payload, readonly: +cmd.readonly, timeout_ms: cmd.timeoutMs,
    safe_until_ms: cmd.safeUntilMs ?? null, boot_id: null, lease_until_ms: null,
  }))), "Stored request or generation disagrees with the decision");
  const alarms = db.prepare(`SELECT * FROM timers WHERE instance_id=? AND status='Active' ORDER BY timer_id`)
    .all(id).map(t => ({ name: t.name, due: t.due_at_ms }));
  const inbox = db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id=? ORDER BY seq")
    .all(id).map(row => JSON.parse(row.event_json));
  requireThat(same(alarms, frame.timers) && same(inbox, frame.deferred),
    "Stored deadlines or queued events disagree with the decision");
  if (id !== caller || batchCaller) return;
  const wait = local?.waiting();
  if (!frame.waiting) requireThat(!wait, "Unexpected local wait");
  else requireThat(wait?.caller === caller && wait.wait_tag === frame.state.tag &&
    wait.operation === frame.waiting.operation && wait.attempt_id === frame.waiting.attemptId &&
    same(JSON.parse(wait.subject_json), frame.waiting.subject), "Local subject or caller changed");
}

// Discovery returns the batch assigned by flush. The final replay
// reconstructs it from scratch, without seeding rows or local events.
export async function replay(p, prefix, target, second, caller = defaultCaller) {
  const trace = [], decisions = [], snapshots = [], committed = [];
  const timeout = target?.timeout === true, emits = [];
  if (timeout) requireThat(prefix && p.writer && !second && !target.frontier && !target.witness,
    "Writer timeouts need one real caller and no local answer");
  let now = 0, round, emitted;
  const store = new SqliteGammaStore({
    dbPath: target?.checkpoint?.dbPath ?? ":memory:", enforceClockOrder: target?.checkpoint?.clock === true,
    bootId: "repeat", nowMs: () => now, onTrace: t => {
      decisions.push(t);
      if (target?.witness) committed.push(t);
    },
  });
  try {
    const { db } = store;
    const batch = second && batchReplay(p,store,[prefix,second],() => round,check);
    const local = batch || (p.writer && bind(p, store, caller, () => { throw new Error("Unexpected local answer"); }));
    const effects = {
      execEmit(cmd) {
        if (!emitted) throw new Error("Unexpected emit");
        emitted.push(cmd);
      },
      async execSend(claim) {
        requireThat(round && !round.seen && same(claim, round.claim), "Unexpected, changed or stale claim");
        const row = db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?")
          .get(claim.instanceId, claim.attemptId);
        requireThat(row?.status === "Dispatched" && row.claim_gen === 1 && row.kind === claim.kind &&
          row.boot_id === store.bootId && row.lease_until_ms === now + store.leaseDurationMs &&
          same(JSON.parse(row.payload_json), claim.payload) && !!row.readonly === claim.readonly &&
          row.timeout_ms === claim.timeoutMs && row.safe_until_ms === claim.safeUntilMs,
          "Dispatched row disagrees with the claim");
        round.seen = row;
        round.claim = claim;
        if (round.frontier) throw frontier;
        if (round.reply.tag === "TimedOut") now += claim.timeoutMs;
        return structuredClone(round.reply);
      },
    };
    const task = createRunner(p.machine, store, effects);
    const writer = p.writer && createRunner(p.writer.machine, store, effects);

    function record(id, machine, step, version) {
      if (batch && machine === p.writer.machine) batch.committed(step,decisions);
      const [row] = decisions;
      const { input, frame, reply } = step;
      requireThat(decisions.length === 1 && row.instanceId === id && row.nowMs === now && now === frame.now &&
        !row.deferred && row.stateTag === frame.state.tag && row.phase === (reply ? "Step" : "Init") &&
        row.eventKind === (input.event?.kind ?? "Init"), "Expected exactly one matching committed decision");
      decisions.length = 0;
      check(db, machine, id, frame, version, local, !!batch && machine === p.machine, caller);
      const line = reply ? machine.source.states[trace.at(-1).state].on[row.eventKind] : machine.source.init;
      trace.push({ instance: id, machine: machine.name, atMs: now, event: row.eventKind, line, state: row.stateTag,
        ...(reply ? { request: round.claim, reply } : { args: input.init }) });
    }

    async function run(id, path, cycle, isTask = id === caller) {
      const driver = isTask ? task : writer;
      const machine = isTask ? p.machine : p.writer.machine;
      for (const [i, step] of path.entries()) {
        if (timeout && !isTask) {
          emitted = [];
          if (i > cycle) {
            requireThat(step.reply?.tag === "TimedOut","A different reply occurred during the timeout period");
            emits.push(emitted);
          }
        }
        if (i === 0) {
          if (isTask) {
            requireThat(step.input.atMs === now, "Caller start uses a different clock");
            requireThat(driver.create(id, step.input.init).accepted, "Start failed");
          }
        } else {
          const [cmd] = path[i - 1].frame.pending;
          const claim = claimFor(cmd, id);
          round = { claim, reply: step.reply };
          const stats = await driver.pump(id);
          requireThat(round.seen && same(stats,
            { intentsDispatched: 1, abandonedRecovered: 0, timersFired: 0, intentsExpired: 0 }),
            "Expected one new claim, no timer, expiry or recovery");
          const row = db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?").get(id, cmd.attemptId);
          requireThat(same({ ...row }, { ...round.seen, status: "Settled" }), "Claim did not settle exactly");
        }
        record(id, machine, step, i + 1);
        if (!isTask && batch) batch.verify();
        else if (!isTask) {
          check(db, p.machine, caller, prefix.at(-1).frame, prefix.length, local, false, caller);
          requireThat(local.waiting()?.batch === id, "Writer no longer owns the original live call");
          if (timeout) requireThat(same(local.request(id),target.queue),"Assigned work changed during timeout replay");
        }
        if (cycle !== undefined && i >= cycle) {
          const snap = repetitionImage(db,id,now,!!local);
          if (timeout) {
            // record() already checked the advancing clock at every step.
            snap.atMs = snap.live.now;
            delete snap.live.now;
          }
          snapshots.push(snap);
        }
      }
    }

    let id = caller;
    if (batch) {
      for (const c of batch.callers) await run(c.id,c.path,undefined,true);
      const assigned = batch.flush();
      if (!target) return assigned;
      requireThat((target.frontier || target.witness || target.checkpoint) && same(assigned.input,target.path[0].input),
        "Two-item batch changed on replay");
      id = assigned.input.init.batch;
    } else if (prefix) {
      await run(id, prefix);
      const wait = local.waiting();
      requireThat(wait && wait.batch === null, "Expected one unassigned call");
      id = local.flush();
      requireThat(id, "Expected the real queue to assign the call");
      const queue = local.request(id);
      const init = { batch: id, head: queue.head, tail: queue.tail };
      if (!target) return { queue, input: { atMs: now, init } };
      requireThat(same(init, target.path[0].input.init), "Batch allocation changed on replay");
    }
    const start = trace.length + (target.start ?? 0);
    await run(id, target.path, target.start);
    if (target.checkpoint) {
      // A guard comparison needs the actual assigned prefix, optionally
      // interrupted after the claim and before any adapter work.
      const { pending } = target.path.at(-1).frame;
      requireThat(prefix && writer && id !== caller && pending.length === 1, "Expected one Writer request");
      batch?.verify();
      if (target.checkpoint.claimed) {
        const claims = store.claimPendingOutbox(id, now, p.writer.machine.protocol.command);
        requireThat(same(claims, [claimFor(pending[0], id)]), "Different Writer claim");
      }
      const rows = db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
      return { id, now, trace, rows };
    }
    if (target.witness) {
      batch.verify();
      const role = target.witness;
      const first = batch.callers[0].id;
      const instance = role === "writer" ? id : first;
      const rows = db.prepare("SELECT attempt_id AS id, kind, status, claim_gen AS generation FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(instance);
      const calls = db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
      const state = store.getState(instance).state;
      return { trace, instance, state, rows, calls, committed: committed.filter(t => t.instanceId === instance) };
    }
    // An exchange witness ends at the handoff of the next write. Check
    // the actual adapter claim without manufacturing a terminal response.
    if (target.frontier) {
      const { pending } = target.path.at(-1).frame;
      const waiting = local?.waiting();
      requireThat(prefix && pending.length === 1 && !pending[0].readonly && waiting?.batch === id,
        "Expected one Writer claim and its waiting caller");
      const claim = claimFor(pending[0], id);
      round = { claim, frontier: true };
      let stopped = false;
      try { await writer.pump(id); }
      catch (e) { if (e !== frontier) throw e; stopped = true; }
      const row = db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?").get(id, claim.attemptId);
      requireThat(stopped && round.seen && !decisions.length && same(row, round.seen) && same(waiting, local.waiting()),
        "The unanswered write did not remain at the adapter");
      return { trace, waiting: { ...waiting }, write: round.claim, ...(batch && {batch:batch.evidence()}) };
    }
    const n = target.period;
    requireThat(snapshots.length === 2 * n + 1, "Missing repeat steps");
    for (let i = 1; i < snapshots.length; i++) {
      const { history, counters, live } = snapshots[i], last = snapshots[i - 1];
      requireThat(["version", "next", "attemptId"].every(k => counters[k] === last.counters[k] + 1) &&
        counters.next === counters.attemptId + 1 && history.length === last.history.length + 1 &&
        history.at(-1).attempt_id === last.counters.attemptId && same(history.slice(0, -1), last.history),
        "Expected a fresh attempt and one more unchanged settled request");
      if (i >= n && !same(live, snapshots[i - n].live))
        throw new Unsupported("The live SQLite rows differ, including timer identities and peer state");
    }
    const boundaries = [0, n, 2 * n].map(i => {
      const { live, counters, history } = snapshots[i];
      return { step: start + i, ...counters, settled: history.length, digest: hash(JSON.stringify(live)),
        ...(timeout && { atMs:snapshots[i].atMs }) };
    });
    return { trace, start, period: n, boundaries, ...(timeout && { emits }) };
  } finally { store.close(); }
}

// The search chooses inputs. Only the real runner takes a transition,
// allocates an attempt, chooses work or delivers UncertainCrash.
import { setImmediate } from "node:timers/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ContractError, createRunner, sameValue, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { interruptedRow } from "./retired-writes.mjs";
import { compile, hash, methodOf, requireThat, same } from "./load.mjs";
import { holdOriginal } from "./delayed-write.mjs";
import { coldReceipts } from "./recovery-receipts.mjs";
import { dispatchAudit } from "./recovery-dispatch.mjs";
import { layoutOf } from "./recover-runtime.mjs";
import { alternatives, inspect } from "./value-probe.mjs";
import { accepts, distinct, examples, hints } from "./sample-values.mjs";
import { bind, echoes, pair, Unsupported } from "./recover-local.mjs";

export { Unsupported };

export async function load(compiler, file, discover = false, peerFile) {
  const runtime = new URL(discover ? "./recover-probe.mjs" : "./recover-runtime.mjs", import.meta.url).href;
  async function program(file) {
    const { bindings, digest } = await compile(compiler, file, runtime);
    const machine = Object.values(bindings).find(v => v?.source && v?.protocol && typeof v.step === "function");
    if (!machine) return;
    const views = bindings.gammaEntry?.model.views ?? Object.entries(bindings).find(([k]) => k.endsWith("Views"))?.[1] ?? {};
    return { machine, views, digest, discover, file, layout: layoutOf(machine.protocol), hints: hints(bindings, machine) };
  }
  const entry = await program(file);
  if (!entry) throw new Unsupported("Need a compiled machine or task");
  return pair(entry, peerFile, program);
}

export function inputs(p, limit) {
  const values = examples(p, ["record", p.layout.args], limit);
  if (!values.length) throw new Unsupported("Could not generate arguments satisfying the declared types");
  return values;
}

// A record inside the wire request can contain the value compared with
// a scalar reply. These are proposals only, checked like any other input.
function nestedValues(payload) {
  let budget = 32;
  const values = new Set();
  function visit(x,depth) {
    if (budget-- <= 0 || values.size >= 6) return;
    if (x && typeof x === "object") {
      for (const v of Object.values(x)) {
        visit(v,depth+1);
        if (budget <= 0 || values.size >= 6) return;
      }
    } else if (depth > 1 && x != null) values.add(x);
  }
  visit(payload,0);
  return values;
}

export function answers(p, claim, context, gaps, queue, caller, extra) {
  const { kind, payload } = claim;
  const replies = [], alternatives = [];
  for (const [tag, shape] of Object.entries(p.layout.operations[kind].replies)) {
    if (tag === "Expired" || tag === "UncertainCrash") continue; // runner only
    const generated = examples(p, shape, 8, [payload, context]);
    const [first, ...rest] = generated;
    // Try both a generated value and a possible echo, even when wire names
    // differ. Try the first value per tag before any second values.
    const values = shape === null ? [undefined] : distinct([first, ...Object.values(context), ...Object.values(payload), ...rest]);
    const localTag = queue && p.machine.local.reply.split("::")[1];
    const evidence = queue && same(shape, p.layout.operations[queue.operation].replies[localTag]);
    const matches = [];
    function proposal(value) {
      if (matches.some(other => same(value, other.value))) return;
      const result = shape === null ? { tag } : { tag, value };
      if (!accepts(() => p.machine.protocol.reply(kind, result))) return;
      try {
        p.machine.protocol.exchange(kind, payload, context, result, queue);
        if (evidence) {
          const echoed = { tag: localTag, value };
          p.machine.protocol.exchange(queue.operation, queue.head, context, echoed);
          caller.machine.protocol.exchange(queue.operation, queue.head, caller.context, echoed);
        }
      } catch (error) { if (error instanceof ContractError) return; throw error; }
      return result;
    }
    for (const value of evidence ? echoes(values, generated, queue.head) : values) {
      const result = proposal(value);
      if (result) matches.push(result);
      if (matches.length === 2) break;
    }
    if (extra && shape !== null) for (const value of nestedValues(payload)) {
      const result = proposal(value);
      if (result) extra.push(result);
    }
    if (matches.length) replies.push(matches[0]);
    else gaps.add("No accepted sample for " + kind + "::" + tag);
    if (matches.length > 1) alternatives.push(matches[1]);
  }
  if (!replies.length) throw new Unsupported("Could not generate a valid reply for " + kind);
  return [...replies, ...alternatives];
}

// One separate file, two recipient policies. The UNIQUE index protects an
// exact method + payload pair, not an inferred business ID or intent.
function recipient(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS log(request TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS once_only(request TEXT PRIMARY KEY NOT NULL);`);
  const append = db.prepare("INSERT INTO log VALUES (?)");
  const insert = db.prepare("INSERT OR IGNORE INTO once_only VALUES (?)");
  function accept({ kind, payload }) {
    const key = JSON.stringify([methodOf(kind), payload], (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
    db.exec("BEGIN IMMEDIATE");
    append.run(key);
    const repeat = !insert.run(key).changes;
    db.exec("COMMIT");
    return repeat;
  }
  function records() {
    // Inspect both recipient tables. An extra entry in once_only with no
    // corresponding ordinary write would disappear in a left join.
    return db.prepare(`WITH writes AS (
        SELECT request, rowid AS seq, 1 AS ordinary, 0 AS idempotent FROM log
        UNION ALL SELECT request, NULL, 0, 1 FROM once_only
      )
      SELECT request, SUM(ordinary) AS ordinary, SUM(idempotent) AS idempotent
      FROM writes GROUP BY request ORDER BY MIN(seq), request`).all().map(row => {
      const [kind, payload] = JSON.parse(row.request);
      return { kind, payload, ordinary: row.ordinary, idempotent: row.idempotent };
    });
  }
  return { accept, records, close: () => db.close() };
}

const tables = ["envelopes", "machine_owners", "consumed_events", "outbox", "timers", "deferred_inbox",
  "runtime_requirements", "sqlite_sequence"];
const id = "sample";

export function session(p, { dir, restart, hit, gaps = new Set() } = {}) {
  let now = restart?.now ?? 0;
  const metadata = dispatchAudit(restart, id, () => now);
  p = { ...metadata.observe(p), writer: p.writer && metadata.observe(p.writer) };
  const { machine } = p;
  const program = instanceId => instanceId === id ? p : p.writer;
  const scope = instanceId => p.writer ? { instanceId, machine: program(instanceId).machine.name } : {};
  const rows = p.writer ? [...tables, "local_binding", "local_calls"] : tables;
  const dbPath = name => dir ? join(dir, name + ".sqlite") : ":memory:";
  const peer = recipient(dbPath("peer"));
  const held = p.writer ? undefined : holdOriginal(restart, peer, machineDigest);
  const trace = [], checks = [];
  const last = new Map([[id, restart?.saved.state.tag]]);
  for (const row of restart?.saved.local ?? []) if (row.batch) last.set(row.batch, row.writer.state.tag);
  let stale = restart?.claim && restart.redeliver[0];
  let round;
  const store = new SqliteGammaStore({
    dbPath: dbPath("gamma"), bootId: restart?.repeated ? "third" : restart ? "second" : "first", nowMs: () => now,
    onTraceError: metadata.failed,
    onTrace({ eventKind, phase, stateTag, deferred, instanceId, nowMs }) {
      const { machine } = program(instanceId);
      const source = machine.source.states[last.get(instanceId)];
      const line = phase === "Init" ? machine.source.init : source?.on[eventKind] ?? source?.line;
      const step = { ...scope(instanceId), atMs: now, event: eventKind, line, state: stateTag, deferred, phase };
      metadata.committed(machine, instanceId, nowMs, step, db);
      const call = round?.calls.find(c => !c.seen && c.event.kind === eventKind &&
        (!step.replyTo || (step.replyTo.attemptId===c.event.attemptId && step.replyTo.claimGen===c.event.claimGen)));
      if (call) {
        call.seen = true;
        requireThat(sameValue(step.answer,call.reply.value), "Generated decision received a different adapter answer");
        if (round.verified && instanceId === round.instanceId) step.localReply = p.local.reply;
      }
      if (instanceId === id && eventKind === p.local?.reply) step.answer = round?.verified?.evidence;
      trace.push(step);
      last.set(instanceId, stateTag);
    },
  });
  const { db } = store;
  // Observe the cold image before binding can touch any rows.
  if (restart) requireThat(restart.fingerprint === fingerprint(), "Durable rows changed across process death");
  const local = p.writer && bind(p, store, id, (subject, evidence) => {
    // The store has staged the Writer change but has not resumed the
    // caller. Keep the checkpoint from before this dispatch began.
    const verified = local.validate(round, subject, evidence);
    round.verified = verified;
    hit?.("before-local-commit", round.calls[0].at, round.beforeReply);
    return true;
  });
  const effects = {
    execEmit(cmd) { trace.push({ emit: cmd.kind, payload: cmd.payload }); },
    async execSend(claim) {
      metadata.check(db, claim);
      const { instanceId, kind, payload, attemptId, claimGen, readonly, timeoutMs, safeUntilMs } = claim;
      const read = round.hold?.reads.get(attemptId);
      if (round.hold && !read) {
        // Keep the unanswered companions reserved in the real pump.
        requireThat(readonly && claimGen === 1, "Expected a fresh sibling read");
        trace.push({ atMs: now, send: kind, payload, attemptId, claimGen, readonly, timeoutMs, safeUntilMs, repeat: false });
        return (round.hold.pending ??= Promise.withResolvers()).promise;
      }
      // Between reclaim and the new reply, an old read still has the
      // correct attempt ID. Only its generation is stale.
      if (stale && instanceId === restart.claim.instanceId && attemptId === stale.attemptId) {
        requireThat(readonly && restart.claim.readonly && claimGen === stale.claimGen + 1 &&
          kind === restart.claim.kind && same(payload, restart.claim.payload), "Reclaimed read changed " + kind);
        rejectStale(claimGen);
      }
      const queue = instanceId === id ? undefined : local.request(instanceId);
      const extra = readonly && restart?.cut === "after-write" && instanceId === restart.claim.instanceId ? [] : undefined;
      let choices;
      if (round.receipt) {
        const proposed = coldReceipts(p,restart,trace,claim,store.getContext(instanceId));
        const selected = proposed.find(s=>same(s.receipt,round.receipt) && same(s.replies,round.script));
        requireThat(selected && now===restart.now && !round.calls.length && !round.confirmed && !round.echo,
          "Lookup receipt or live handoff changed on replay");
        choices = selected.replies;
      } else if (round.confirmed || read || round.reclaimed) {
        // This extra script came from a separate guarded execution. Do
        // not trust its values here. The live handoff owns the reply.
        const expected = read ?? round.confirmed ?? restart.claim, answer = read?.reply ?? round.script[0];
        const cold = round.reclaimed && restart?.cut==="read-in-flight" && readonly &&
          restart.claim.claimGen===1 && !round.confirmed && !read;
        requireThat((cold || (!restart && !round.reclaimed)) && !p.writer && instanceId===id &&
          (read ? readonly && !read.gate : round.calls.length===0 && round.script.length===1) &&
          kind===expected.kind && attemptId===expected.attemptId && claimGen===(cold?2:1) &&
          !["UncertainCrash","Expired"].includes(answer.tag),"A reply path used a different handoff");
        machine.protocol.reply(kind,answer);
        machine.protocol.exchange(kind,payload,store.getContext(instanceId),answer);
        choices = [answer];
      } else choices = answers(program(instanceId), claim, store.getContext(instanceId), gaps, queue,
        queue && { machine, context: store.getContext(id) }, extra);
      // Keep the scripted receipt intact across the adapter boundary.
      const reply = round.receipt ? structuredClone(choices[0]) : round.script[round.calls.length] ?? choices[0];
      requireThat((round.echo ? extra : choices)?.some(r => same(r, reply)), "A sampled reply changed on replay");
      const event = { kind: kind + "::" + reply.tag, attemptId, claimGen,
        ...(reply.value === undefined ? {} : { payload: reply.value }) };
      // Several same-operation writes can be dispatched before either
      // commits a reply. Their recovery order is observable after a crash.
      const sibling = readonly || !hit ? 0 : db.prepare(
        "SELECT COUNT(*) AS n FROM outbox WHERE instance_id=? AND kind=? AND status='Dispatched' AND attempt_id<?"
      ).get(instanceId,kind,attemptId).n;
      const at = { ...scope(instanceId), state: last.get(instanceId), kind, claim, redeliver: [event], sibling };
      if (round.earlier) {
        // Both caller commits happen while this adapter is outstanding.
        // The interruption must preserve their order and the open claim.
        requireThat(!restart && readonly && round.confirmed && round.earlier.length===2,
          "Expected two callers during a fresh read");
        for (const input of round.earlier) {
          trace.push({atMs:now,input});
          const result=runner.dispatch(id,input);
          requireThat(result.accepted && !result.duplicate && trace.at(-1).deferred &&
            trace.at(-1).event===input.kind && last.get(id)===at.state && store.ownsClaim(claim),
            "A caller did not defer under the interrupted read");
        }
      }
      round.calls.push({ choices, reply, event, claim, at, extra });
      hit?.(readonly ? "read-in-flight" : "before-write", at);
      held?.observe(claim, reply, trace.length);
      const repeat = !readonly && peer.accept(claim);
      const sent = { ...scope(instanceId), atMs: now, send: kind, payload, attemptId, claimGen, readonly,
        timeoutMs, safeUntilMs, repeat };
      if (round.echo) sent.nestedEcho = true;
      trace.push(sent);
      if (!readonly) hit?.("after-write", at);
      if (read) await (read.gate = Promise.withResolvers()).promise;
      if (round.during) {
        requireThat(!readonly && round.calls.length === 1 && p.layout.events[round.during.kind] === null,
          "Expected one write and a caller without a payload");
        trace.push({ atMs:now, input:round.during });
        const result = runner.dispatch(id,round.during);
        requireThat(result.accepted && !result.duplicate, "Intervening caller was rejected");
      }
      sent.reply = reply;
      if (hit && queue) round.beforeReply = snapshot();
      return reply;
    },
  };
  const runner = createRunner(machine, store, effects);
  const writer = p.writer && createRunner(p.writer.machine, store, effects);
  const driver = instanceId => instanceId === id ? runner : writer;

  // Compare *all* rows, including inactive generations, context, timers
  // and buffered input. Do not use the program's own view as an oracle.
  function machineDigest() {
    return hash(JSON.stringify(rows.map(t => db.prepare("SELECT * FROM " + t + " ORDER BY rowid").all())));
  }
  function fingerprint() {
    return hash(JSON.stringify([machineDigest(), peer.records()]));
  }
  function saved() {
    metadata.check(db);
    const { state, version } = runner.getState(id);
    const views = Object.fromEntries(Object.entries(p.views).map(([k, fn]) => [k, fn(state)]));
    const work = db.prepare(`SELECT instance_id, kind, attempt_id AS attemptId, claim_gen AS claimGen, status,
      readonly, timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs, payload_json AS payload FROM outbox
      WHERE status IN ('Pending','Dispatched') ORDER BY instance_id, attempt_id`)
      .all().map(({ instance_id, ...r }) => ({ ...scope(instance_id), ...r, readonly: !!r.readonly, payload: JSON.parse(r.payload) }));
    const timers = [...last.keys()].flatMap(key =>
      store.findDueTimers(key, Number.MAX_SAFE_INTEGER).map(t => ({ ...scope(key), ...t })));
    return { state, version, views, local: local?.snapshot(state), work, nowMs: now, timers,
      settled:metadata.settlements(),
      ...(metadata.changedBody() && { changedBody:metadata.changedBody() }),
      buffered: db.prepare("SELECT COUNT(*) AS n FROM deferred_inbox").get().n, writes: peer.records() };
  }
  function duplicate(event, activeGeneration) {
    const before = fingerprint();
    const target = restart.instanceId ?? id;
    let result;
    try { result = driver(target).dispatch(target, event); }
    catch (error) { throw Error("Replayed " + event.kind + " was not ignored. " + error.message); }
    requireThat(!result.accepted && result.duplicate && before === fingerprint(),
      "Replayed " + event.kind + " was accepted or changed durable data");
    checks.push({ ...scope(target), event, activeGeneration });
  }
  function rejectStale(activeGeneration) {
    duplicate(stale, activeGeneration);
    stale = undefined;
  }
  function start(args) {
    if (!restart) {
      runner.create(id, args);
      hit?.("created", { ...scope(id), state: last.get(id), kind: "Init", redeliver: [] });
      return;
    }
    requireThat(restart.fingerprint === fingerprint(), "Binding changed the saved local calls");
    metadata.check(db, restart.claim);
    if (restart.cut === "before-assignment") {
      assign();
      return machineDigest();
    }
    if (restart.cut === "assigned")
      requireThat(local.flush() === null && restart.fingerprint === fingerprint(), "Batch was assigned twice on reboot");
    if (restart.claim) {
      requireThat(store.findAbandonedDispatched(restart.claim.instanceId, now).some(r =>
        r.attemptId === restart.claim.attemptId && r.claimGen === restart.claim.claimGen),
        "The interrupted claim was not recoverable on reboot");
      return;
    }
    for (const event of restart.redeliver) {
      if (restart.cut === "before-input-commit") {
        trace.push({ atMs: now, input: event });
        const result = runner.dispatch(id, event);
        requireThat(result.accepted && !result.duplicate, "An uncommitted input was lost on redelivery");
      }
      duplicate(event);
    }
    if (restart.cut === "before-input-commit") return machineDigest();
  }

  function actions(index, resume = false) {
    const wake = runner.wake(id);
    const choices = [];
    const pending = local?.waiting();
    if (pending) {
      if (!pending.batch) choices.push({ atMs: now, flush: true });
      else {
        const next = writer.wake(pending.batch);
        if (next.kind !== "Blocked") choices.push({ atMs: next.dueAtMs ?? now, instanceId: pending.batch });
      }
    }
    if (wake.kind !== "Blocked") choices.push({ atMs: wake.dueAtMs ?? now });
    if (restart && !resume) return choices;
    const due = store.findDueTimers(id, Number.MAX_SAFE_INTEGER)[0]?.dueAtMs;
    if (due > now && wake.kind === "RunnableNow") choices.push({ atMs: due });
    const source = machine.source.states[last.get(id)];
    if (!source || machine.terminalTags.has(last.get(id))) return choices;
    for (const kind of machine.inputs.events) {
      if (!Object.hasOwn(source.on, kind) && (resume || !source.defer.includes(kind))) continue;
      const samples = examples(p, p.layout.events[kind], 2, [store.getContext(id)]);
      if (!samples.length) gaps.add("No sample for input " + kind);
      for (const payload of samples) choices.push({ atMs: now,
        event: { kind, eventId: "input-" + index, ...(payload === undefined ? {} : { payload }) } });
    }
    return choices;
  }
  function assign() {
    const batch = local.flush();
    requireThat(batch && local.waiting()?.batch === batch && local.flush() === null,
      "Expected exactly one Writer assignment for the queued call");
    return batch;
  }
  // After any serial reads, a pump can still be waiting for siblings
  // when a later pump fires the timer and claims its write.
  async function timed({ prefix, during, ...action }) {
    const { reads, timer } = prefix;
    const byAttempt = new Map(reads.map(r=>[r.attemptId,{...r}]));
    const { work, timers, buffered, settled } = saved();
    requireThat(!restart && !p.writer && now===0, "Expected a fresh start for timed handoff");
    if (buffered || !same(settled.map(s=>[s.kind,s.attemptId,s.claimGen]),prefix.prior ?? []) ||
        (!reads.length && (!settled.length || work.length)) ||
        byAttempt.size!==reads.length || timers.length!==1 || !same(timers[0],timer) ||
        !reads.every(r=>work.some(w=>w.attemptId===r.attemptId && w.kind===r.kind)) ||
        timer.dueAtMs!==action.atMs || action.atMs<=0 || !work.every(w=>
          w.readonly && w.status==="Pending" && (w.safeUntilMs==null || w.safeUntilMs>0) &&
          w.timeoutMs>(byAttempt.has(w.attemptId) ? 0 : action.atMs)))
      throw new Unsupported("Different reads or timer before the timed handoff");
    // The last serial reply may itself have armed this timer. No extra
    // pump at time zero, and no opportunity to dispatch unrelated work.
    if (!reads.length) return apply(action,during);
    const hold = {reads:byAttempt}, stop = new Error("End of timed prefix");
    round = { hold, script:[], calls:[], instanceId:id };
    let failure;
    const pending = runner.pump(id).catch(e=>{ if (e!==stop) failure = e; });
    try {
      // The adapter calls can arrive in a different order than their
      // answers. Release one at a time and verify its actual settlement.
      await setImmediate();
      for (const [i,{attemptId}] of reads.entries()) {
        const call = round.calls.find(c=>c.claim.attemptId===attemptId);
        const {gate} = byAttempt.get(attemptId);
        requireThat(round.calls.length===reads.length && call && gate,"Missing live read before the timed handoff");
        gate.resolve();
        await setImmediate();
        const next = saved();
        requireThat(call.seen && next.settled.length===settled.length+i+1 && next.settled.at(-1).attemptId===attemptId,
          "Expected one read settlement before the timed handoff");
        if (next.buffered || !same(next.timers,timers) || next.work.length!==work.length-i-1 ||
            !next.work.every(w=>w.readonly && w.status==="Dispatched" && w.claimGen===1))
          throw new Unsupported("Other work intervened before the timed handoff");
      }
      return await apply(action,during);
    } finally {
      hold.pending?.reject(stop);
      for (const read of byAttempt.values()) read.gate?.reject(stop);
      await pending;
      if (failure) throw failure;
    }
  }
  async function apply(action,during) {
    if (action.prefix) return timed(action);
    now = action.atMs;
    const target = action.instanceId ?? id;
    const state = last.get(target);
    if (action.flush) {
      const info = { ...scope(id), state, kind: p.local.operation, redeliver: [] };
      hit?.("before-assignment", info);
      assign();
      hit?.("assigned", info);
      return [];
    }
    if (action.event) {
      const info = { ...scope(id), state, kind: action.event.kind, redeliver: [action.event] };
      hit?.("before-input-commit", info);
      trace.push({ atMs: now, input: action.event });
      const decide = () => runner.dispatch(id, action.event);
      const { result, pairs } = p.discover && !action.probe ? inspect(decide) : { result: decide() };
      requireThat(result.accepted && !result.duplicate, "Fresh caller input was rejected");
      hit?.("input-committed", info);
      const suggestions = [];
      if (pairs?.size) {
        for (const payload of alternatives(action.event.payload, pairs)) {
          const event = { ...action.event, payload };
          if (accepts(() => machine.protocol.event(event))) suggestions.push({ ...action, event, probe: true });
          if (suggestions.length >= 2) break;
        }
      }
      return suggestions;
    }

    const due = store.findDueTimers(target, now);
    round = { script: action.replies ?? [], calls: [], instanceId: target,
      echo:action.echo, receipt:action.receipt, confirmed:action.confirmed, during,
      earlier:action.earlier, reclaimed:action.reclaimed };
    const recovering = stale && target === restart.claim.instanceId;
    const start = trace.length;
    const stats = await driver(target).pump(target);
    if (round.receipt) requireThat(!start && round.calls.length===1 && round.calls[0].seen &&
      same([round.calls[0].reply],round.script) &&
      stats.intentsDispatched===1 && stats.abandonedRecovered===1 && !stats.timersFired && !stats.intentsExpired,
      "Receipt probe did not settle exactly one recovered lookup");
    if (round.confirmed) requireThat(round.calls.length===1 && round.calls[0].seen &&
      stats.intentsDispatched===1 && !stats.timersFired && !stats.abandonedRecovered && !stats.intentsExpired,
      "Reply example did not commit one ordinary handoff");
    if (round.reclaimed) requireThat(recovering && round.calls.length===1 && round.calls[0].seen &&
      stats.intentsDispatched===1 && !stats.timersFired && stats.abandonedRecovered===1 && !stats.intentsExpired,
      "Expected exactly one reclaimed read with buffered callers");
    if (target !== id) local.committed(target, round.verified, trace.slice(start));
    if (recovering) {
      requireThat(stats.abandonedRecovered > 0, "The interrupted claim did not recover");
      if (restart.saved.work.length === 1 && !due.length && !program(target).machine.terminalTags.has(state)) {
        const { readonly, kind, attemptId, claimGen, payload } = restart.claim;
        const steps = trace.slice(start).filter(s => (s.instanceId ?? id) === target);
        requireThat(readonly
          ? steps.some(t => t.send === kind && t.attemptId === attemptId &&
              t.claimGen === claimGen + 1 && same(t.payload, payload))
          : steps.some(t => t.event === kind + "::UncertainCrash"),
          "Missing recovery transition for " + kind);
      }
    }
    if (recovering && stale) rejectStale();
    const delivered = [];
    for (const { name, timerId, dueAtMs } of due) {
      if (db.prepare("SELECT 1 FROM timers WHERE instance_id=? AND timer_id=? AND status='Fired'").get(target, timerId))
        delivered.push({ kind: name, timerId, payload: { at: dueAtMs } });
    }
    // A caller can cancel the dispatched write. In that case repeat
    // the stale answer on reboot as well as the committed caller.
    if (round.during) {
      const [call] = round.calls;
      requireThat(stats.intentsDispatched===1 && stats.timersFired===1 && !stats.abandonedRecovered &&
        !stats.intentsExpired && (call.seen || db.prepare(
          "SELECT 1 FROM outbox WHERE instance_id=? AND attempt_id=? AND status='Cancelled'").get(id,call.event.attemptId)),
        "Intervening caller left a write unsettled");
      delivered.push(round.during);
    }
    for (const { event } of round.calls) {
      if (round.during || db.prepare("SELECT 1 FROM outbox WHERE instance_id=? AND attempt_id=? AND status='Settled'").get(target, event.attemptId))
        delivered.push(event);
    }
    if (delivered.length) hit?.(round.verified ? "local-committed" : "pump-committed",
      { ...scope(target), state, kind: delivered[0].kind, redeliver: delivered });

    // Vary one answer in a simultaneous group at a time.
    const replies = round.calls.map(c => c.reply);
    const variants = action.replies ? [] : round.calls.flatMap(({ choices }, i) => choices.slice(1).map(reply =>
      ({ ...action, replies: replies.with(i, reply) })));
    // Only vary an actual read reply that issued the same write route.
    // Keep the extra trials off the ordinary search queue.
    const [call] = round.calls;
    if (round.calls.length === 1 && call.extra?.length && !action.echo &&
        trace.slice(start).some(t => t.event === call.event.kind && t.replyTo?.attemptId === call.event.attemptId &&
          t.issued?.some(s => s.kind === restart.claim.kind))) {
      for (const reply of call.extra) if (reply.tag === call.reply.tag)
        variants.push({ ...action, echo:call.event.kind, replies:[reply] });
    }
    return variants;
  }

  function snapshot() { return { saved: saved(), machineDigest: machineDigest(), fingerprint: fingerprint(), now, trace }; }
  return {
    start(args) { const digest = start(args); metadata.check(db); return digest; },
    async apply(action) { const variants = await apply(action); metadata.check(db); return variants; },
    actions, snapshot, saved, checks, trace, held,
    receipts() {
      if (round?.calls.length !== 1 || !round.calls[0].seen || p.writer) return [];
      return coldReceipts(p,restart,trace,round.calls[0].claim,store.getContext(id));
    },
    interruptedRow: () => interruptedRow(db,restart),
    // Independent control on a disposable branch. Never give the program
    // credit or blame for a copy made by the transport.
    transportCopy() {
      const { kind, payload } = restart.claim;
      requireThat(peer.accept(restart.claim), "Recipient did not recognize an exact transport copy");
      return peer.records().find(r => r.kind === methodOf(kind) && same(r.payload, payload));
    },
    killInTransaction(event, kill) {
      store.withTransaction(() => {
        const result = store.dispatchEvent(machine, id, event);
        requireThat(result.accepted && !result.duplicate, "Expected a fresh input before rollback");
        kill();
      });
    },
    killDuringAssignment(kill) {
      store.withTransaction(() => { assign(); kill(); });
    },
    close() { store.close(); peer.close(); },
  };
}

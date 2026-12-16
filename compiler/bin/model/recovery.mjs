// The search chooses inputs. Only the real runner takes a transition,
// allocates an attempt, chooses work or delivers UncertainCrash.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ContractError, createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { compile, hash, requireThat, same } from "./load.mjs";
import { layoutOf } from "./recover-runtime.mjs";
import { alternatives, inspect } from "./value-probe.mjs";
import { accepts, distinct, examples, hints } from "./sample-values.mjs";

export class Unsupported extends Error {}

export async function load(compiler, file, discover = false) {
  const runtime = new URL(discover ? "./recover-probe.mjs" : "./recover-runtime.mjs", import.meta.url).href;
  const { bindings, digest } = await compile(compiler, file, runtime);
  const machine = Object.values(bindings).find(v => v?.source && v?.protocol && typeof v.step === "function");
  if (!machine) throw new Unsupported("Need a compiled machine or task");
  if (machine.local) throw new Unsupported("Local calls need a second machine and an evidence checker");
  const views = bindings.gammaEntry?.model.views ?? Object.entries(bindings).find(([k]) => k.endsWith("Views"))?.[1] ?? {};
  return { machine, views, digest, discover, layout: layoutOf(machine.protocol), hints: hints(bindings, machine) };
}

export function inputs(p, limit) {
  const values = examples(p, ["record", p.layout.args], limit);
  if (!values.length) throw new Unsupported("Could not generate arguments satisfying the declared types");
  return values;
}

function answers(p, claim, context, gaps) {
  const { kind, payload } = claim;
  const replies = [], alternatives = [];
  for (const [tag, shape] of Object.entries(p.layout.operations[kind].replies)) {
    if (tag === "Expired" || tag === "UncertainCrash") continue; // runner only
    const [first, ...rest] = examples(p, shape, 8, [payload, context]);
    // Try both a generated value and a possible echo, even when wire names
    // differ. Try the first value per tag before any second values.
    const values = shape === null ? [undefined] : distinct([first, ...Object.values(context), ...Object.values(payload), ...rest]);
    const matches = values.map(value => shape === null ? { tag } : { tag, value }).filter(result => {
      if (!accepts(() => p.machine.protocol.reply(kind, result))) return false;
      try { p.machine.protocol.exchange(kind, payload, context, result); return true; }
      catch (error) { if (error instanceof ContractError) return false; throw error; }
    });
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
    const key = JSON.stringify([kind, payload], (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
    db.exec("BEGIN IMMEDIATE");
    append.run(key);
    const repeat = !insert.run(key).changes;
    db.exec("COMMIT");
    return repeat;
  }
  function records() {
    return db.prepare(`SELECT request, COUNT(*) AS ordinary,
      (SELECT COUNT(*) FROM once_only o WHERE o.request = l.request) AS idempotent
      FROM log l GROUP BY request ORDER BY MIN(rowid)`).all().map(row => {
      const [kind, payload] = JSON.parse(row.request);
      return { kind, payload, ordinary: row.ordinary, idempotent: row.idempotent };
    });
  }
  return { accept, records, close: () => db.close() };
}

const tables = ["envelopes", "machine_owners", "consumed_events", "outbox", "timers", "deferred_inbox"];
const id = "sample";

export function session(p, { dir, restart, hit, gaps = new Set() } = {}) {
  const { machine } = p;
  const dbPath = name => dir ? join(dir, name + ".sqlite") : ":memory:";
  const peer = recipient(dbPath("peer"));
  const trace = [], checks = [];
  let now = restart?.now ?? 0, last = restart?.saved.state.tag;
  let stale = restart?.claim && restart.redeliver[0];
  let round;
  const store = new SqliteGammaStore({
    dbPath: dbPath("gamma"), bootId: restart ? "second" : "first", nowMs: () => now,
    onTrace({ eventKind, phase, stateTag, deferred }) {
      const source = machine.source.states[last];
      const line = phase === "Init" ? machine.source.init : source?.on[eventKind] ?? source?.line;
      const step = { atMs: now, event: eventKind, line, state: stateTag, deferred, phase };
      const call = round?.calls.find(c => !c.seen && c.event.kind === eventKind);
      if (call) {
        call.seen = true;
        if (call.reply.value !== undefined) step.answer = call.reply.value;
      }
      trace.push(step);
      last = stateTag;
    },
  });
  const { db } = store;
  const runner = createRunner(machine, store, {
    execEmit(cmd) { trace.push({ emit: cmd.kind, payload: cmd.payload }); },
    async execSend(claim) {
      // Between reclaim and the new reply, an old read still has the
      // correct attempt ID. Only its generation is stale.
      if (stale && claim.attemptId === stale.attemptId) rejectStale(claim.claimGen);
      const choices = answers(p, claim, store.getContext(id), gaps);
      const reply = round.script[round.calls.length] ?? choices[0];
      requireThat(choices.some(r => same(r, reply)), "A sampled reply changed on replay");
      const { kind, payload, attemptId, claimGen, readonly } = claim;
      const event = { kind: kind + "::" + reply.tag, attemptId, claimGen,
        ...(reply.value === undefined ? {} : { payload: reply.value }) };
      round.calls.push({ choices, reply, event });
      const at = { state: last, kind, claim, redeliver: [event] };
      hit?.(readonly ? "read-in-flight" : "before-write", at);
      const repeat = !readonly && peer.accept(claim);
      const sent = { atMs: now, send: kind, payload, attemptId, claimGen, readonly, repeat };
      trace.push(sent);
      if (!readonly) hit?.("after-write", at);
      sent.reply = reply;
      return reply;
    },
  });

  // Compare *all* rows, including inactive generations, context, timers
  // and buffered input. Do not use the program's own view as an oracle.
  function machineDigest() {
    return hash(JSON.stringify(tables.map(t => db.prepare("SELECT * FROM " + t + " ORDER BY rowid").all())));
  }
  function fingerprint() {
    return hash(JSON.stringify([machineDigest(), peer.records()]));
  }
  function saved() {
    const { state, version } = runner.getState(id);
    const views = Object.fromEntries(Object.entries(p.views).map(([k, fn]) => [k, fn(state)]));
    const work = db.prepare(`SELECT kind, attempt_id AS attemptId, claim_gen AS claimGen, status, safe_until_ms AS safeUntilMs,
      payload_json AS payload FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY attempt_id`)
      .all().map(r => ({ ...r, payload: JSON.parse(r.payload) }));
    return { state, version, views, work, nowMs: now, timers: store.findDueTimers(id, Number.MAX_SAFE_INTEGER),
      buffered: db.prepare("SELECT COUNT(*) AS n FROM deferred_inbox").get().n, writes: peer.records() };
  }
  function duplicate(event, activeGeneration) {
    const before = fingerprint();
    const result = runner.dispatch(id, event);
    requireThat(!result.accepted && result.duplicate && before === fingerprint(),
      "Replayed " + event.kind + " was accepted or changed durable data");
    checks.push({ event, activeGeneration });
  }
  function rejectStale(activeGeneration) {
    duplicate(stale, activeGeneration);
    stale = undefined;
  }
  function start(args) {
    if (!restart) {
      runner.create(id, args);
      hit?.("created", { state: last, kind: "Init", redeliver: [] });
      return;
    }
    requireThat(restart.fingerprint === fingerprint(), "Durable rows changed across process death");
    if (restart.claim) {
      requireThat(store.findAbandonedDispatched(id, now).some(r =>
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

  function actions(index) {
    const wake = runner.wake(id);
    const choices = [];
    if (wake.kind !== "Blocked") choices.push({ atMs: wake.dueAtMs ?? now });
    if (restart) return choices; // no new callers during recovery
    const due = store.findDueTimers(id, Number.MAX_SAFE_INTEGER)[0]?.dueAtMs;
    if (due > now && wake.kind === "RunnableNow") choices.push({ atMs: due });
    const source = machine.source.states[last];
    if (!source || machine.terminalTags.has(last)) return choices;
    for (const kind of machine.inputs.events) {
      if (!Object.hasOwn(source.on, kind) && !source.defer.includes(kind)) continue;
      const samples = examples(p, p.layout.events[kind], 2, [store.getContext(id)]);
      if (!samples.length) gaps.add("No sample for input " + kind);
      for (const payload of samples) choices.push({ atMs: now,
        event: { kind, eventId: "input-" + index, ...(payload === undefined ? {} : { payload }) } });
    }
    return choices;
  }
  async function apply(action) {
    now = action.atMs;
    const state = last;
    if (action.event) {
      const info = { state, kind: action.event.kind, redeliver: [action.event] };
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

    const due = store.findDueTimers(id, now);
    round = { script: action.replies ?? [], calls: [] };
    const recovering = !!stale;
    const stats = await runner.pump(id);
    if (recovering) {
      requireThat(stats.abandonedRecovered > 0, "The interrupted claim did not recover");
      if (restart.saved.work.length === 1 && !due.length && !machine.terminalTags.has(state)) {
        const { readonly, kind, attemptId, claimGen, payload } = restart.claim;
        requireThat(readonly
          ? trace.some(t => t.send === kind && t.attemptId === attemptId &&
              t.claimGen === claimGen + 1 && same(t.payload, payload))
          : trace.some(t => t.event === kind + "::UncertainCrash"),
          "Missing recovery transition for " + kind);
      }
    }
    if (stale) {
      rejectStale();
    }
    const delivered = [];
    for (const { name, timerId, dueAtMs } of due) {
      if (db.prepare("SELECT 1 FROM timers WHERE timer_id=? AND status='Fired'").get(timerId))
        delivered.push({ kind: name, timerId, payload: { at: dueAtMs } });
    }
    for (const { event } of round.calls) {
      if (db.prepare("SELECT 1 FROM outbox WHERE attempt_id=? AND status='Settled'").get(event.attemptId))
        delivered.push(event);
    }
    if (delivered.length) hit?.("pump-committed", { state, kind: delivered[0].kind, redeliver: delivered });

    // Vary one answer in a simultaneous group at a time.
    if (action.replies) return [];
    const replies = round.calls.map(c => c.reply);
    return round.calls.flatMap(({ choices }, i) => choices.slice(1).map(reply =>
      ({ atMs: now, replies: replies.with(i, reply) })));
  }

  function snapshot() { return { saved: saved(), machineDigest: machineDigest(), fingerprint: fingerprint(), now, trace }; }
  return {
    start, actions, apply, snapshot, saved, checks, trace,
    // Independent control on a disposable branch. Never give the program
    // credit or blame for a copy made by the transport.
    transportCopy() {
      const { kind, payload } = restart.claim;
      requireThat(peer.accept(restart.claim), "Recipient did not recognize an exact transport copy");
      return peer.records().find(r => r.kind === kind && same(r.payload, payload));
    },
    killInTransaction(event, kill) {
      store.withTransaction(() => {
        const result = store.dispatchEvent(machine, id, event);
        requireThat(result.accepted && !result.duplicate, "Expected a fresh input before rollback");
        kill();
      });
    },
    close() { store.close(); peer.close(); },
  };
}

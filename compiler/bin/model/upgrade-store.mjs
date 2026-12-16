// A single generated machine in a disposable database. No application
// service, transport or production store is loaded. Retain runtime guards.
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { compile, requireThat, same } from "./load.mjs";
import { layoutOf } from "./recover-runtime.mjs";
import { answers } from "./recovery.mjs";
import { accepts, examples, hints } from "./sample-values.mjs";
import { inspect, alternatives } from "./value-probe.mjs";

export async function program(compiler, file, prior) {
  const runtime = prior ? undefined : new URL("./recover-probe.mjs", import.meta.url).href;
  const { bindings, digest } = await compile(compiler, file, runtime);
  const entries = Object.entries(bindings).filter(([name, value]) =>
    name.endsWith("Machine") && value?.protocol && typeof value.step === "function");
  requireThat(entries.length === 1, "Expected one executable machine or task in " + file);
  const [[name, machine]] = entries;
  const layout = prior?.layout ?? layoutOf(machine.protocol);
  requireThat(!prior || prior.info.digest === digest, "Build changed during upgrade replay");
  const views = bindings[name.slice(0, -"Machine".length) + "Views"] ?? {};
  const enforcements = layout.rules?.length ?? 0;
  requireThat(machine.protocol.guarded === (enforcements > 0), "Unexpected enforcement mode");
  return {
    machine, views, layout, key: bindings.gammaEntry?.model?.key, hints: hints(bindings, machine),
    info: { file, digest, machine: machine.name, version: machine.version, views: Object.keys(views), enforcements },
  };
}

const id = "sample";

// Predict one handoff from a real pending row. The pump must produce
// this exact claim, including the body, before its reply can be used.
export function nextClaim({ status, ...row }) {
  requireThat(status === "Pending" && Number.isSafeInteger(row.claimGen + 1), "Expected a pending request");
  return { ...row, instanceId: id, claimGen: row.claimGen + 1 };
}

// A scripted caller may enqueue its first local request. Never start a
// Writer or vouch for an answer while comparing remote admissions.
export function linkCaller(p, store) {
  if (p.replayWriter) store.linkWriter(p.machine, p.replayWriter, () => {
    throw new Error("Local evidence is outside this history");
  });
}

export function session(p, dbPath, start, gaps) {
  let now = start ?? 0;
  const { machine } = p;
  const store = new SqliteGammaStore({
    dbPath, bootId: start === undefined ? "original" : "reopened", nowMs: () => now,
  });
  try { linkCaller(p, store); }
  catch (e) { store.close(); throw e; }
  let effects, choices, replies, partial;
  const interrupted = new Error("No answer before restart");
  const runner = createRunner(machine, store, {
    execEmit(cmd) { effects.emits.push(cmd); },
    execSend(claim) {
      const i = effects.calls.length;
      effects.calls.push(claim);
      if (partial) {
        if (same(claim, partial.settled)) return partial.reply;
        throw interrupted;
      }
      if (replies) {
        // A candidate with an extra request cannot be assigned its own
        // convenient answer. Stop and compare the calls already observed.
        if (i >= replies.length) throw new ExtraCall();
        return replies[i];
      }
      const options = answers(p, claim, store.getContext(id), gaps);
      choices.push(options);
      return options[0];
    },
  });
  function snapshot(views) {
    const { state, schemaVer } = runner.getState(id);
    requireThat(schemaVer === machine.version, "The stored schema did not reach the requested version");
    const pending = store.db.prepare(`SELECT kind, status, attempt_id AS attemptId, claim_gen AS claimGen,
      payload_json AS body, readonly, timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs
      FROM outbox WHERE instance_id=? AND status IN ('Pending','Dispatched') ORDER BY attempt_id`)
      .all(id).map(({ body, readonly, ...row }) => ({ ...row, readonly: !!readonly, payload: JSON.parse(body) }));
    const timers = store.findDueTimers(id, Number.MAX_SAFE_INTEGER);
    const deferred = store.db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id=? ORDER BY seq")
      .all(id).map(row => JSON.parse(row.event_json));
    const done = machine.terminalTags.has(state.tag);
    const result = done && (!views.length || state.tag === "Returned") ? state : undefined;
    return {
      ...effects, views: Object.fromEntries(views.map(name => [name, p.views[name](state)])),
      done, ...(result && { result }), pending, timers, deferred, wake: runner.wake(id),
    };
  }

  // Reopening is a release boundary. Migration runs before any view is
  // evaluated, including views of tickets that have already completed.
  function reopen() { store.upgrade(machine); }
  async function apply(action, suggest = false) {
    requireThat(Number.isSafeInteger(action.atMs) && action.atMs >= now, "Invalid simulated clock");
    now = action.atMs;
    choices = [];
    replies = action.replies;
    partial = action.partial;
    effects = { calls: [], emits: [] };
    if (action.init) runner.create(id, action.init);
    else if (partial) {
      // Pump the real batch. One adapter declines to answer. The runner
      // waits for every handoff, so no callback can race the checkpoint.
      try { await runner.pump(id); }
      catch (e) { if (e !== interrupted) throw e; }
      const { settled, outstanding } = partial;
      requireThat(effects.calls.length === 2 && [settled, outstanding].every(c =>
        effects.calls.some(actual => same(c, actual))), "Different calls before interruption");
      // A failed handler may be hidden by the other adapter's failure.
      // Check both durable rows, including the exact generations. Entering
      // another state can legitimately cancel the sibling.
      const row = store.db.prepare(`SELECT status FROM outbox WHERE instance_id = ?
        AND kind = ? AND attempt_id = ? AND claim_gen = ?`)
        .get(id, settled.kind, settled.attemptId, settled.claimGen);
      if (row?.status !== "Settled" || !store.ownsClaim(outstanding)) {
        throw new NoPartial("No committed reply with a live sibling");
      }
    }
    else if (action.claim) {
      // Stop after the durable claim and before the recipient is called.
      const batch = store.claimPendingOutbox(id, now, machine.protocol.command);
      requireThat(batch.length, "No request to interrupt");
    } else if (action.event) {
      const dispatch = () => runner.dispatch(id, action.event);
      const { result, pairs } = suggest && !action.probe ? inspect(dispatch) : { result: dispatch() };
      const { accepted, duplicate, deferred } = result;
      effects.delivery = { accepted, duplicate, deferred };
      // A failed equality can suggest a different event value. Keep the
      // observed comparison result and test the alternative in a new copy.
      const variants = [];
      if (pairs?.size) {
        for (const payload of alternatives(action.event.payload, pairs)) {
          const event = { ...action.event, payload };
          if (accepts(() => machine.protocol.event(event))) variants.push({ ...action, event, probe: true });
          if (variants.length === 2) break;
        }
      }
      return { actual: action, variants };
    } else {
      await runner.pump(id);
      if (!replies) {
        const defaults = choices.map(a => a[0]);
        return {
          actual: { ...action, replies: defaults },
          variants: choices.flatMap((options, i) => options.slice(1).map(answer =>
            ({ ...action, replies: defaults.with(i, answer) }))),
        };
      }
    }
    return { actual: action, variants: [] };
  }

  function actions(current, bounds) {
    if (current.done) return [];
    const next = [];
    const atMs = current.wake.dueAtMs ?? now;
    if (current.wake.kind !== "Blocked") {
      if (atMs <= bounds.elapsedMs) next.push({ atMs, pump: true });
      else gaps.add("elapsedMs");
    }
    const state = runner.getState(id).state.tag;
    const source = machine.source.states[state];
    const later = [];
    for (const kind of machine.inputs.events) {
      if (source.defer.includes(kind) && current.deferred.length >= bounds.replay) {
        gaps.add("replay");
        continue;
      }
      // A previously ignored caller input can become significant. Exercise
      // it after inputs that were handled or buffered in the old state.
      const target = Object.hasOwn(source.on, kind) || source.defer.includes(kind) ? next : later;
      const values = examples(p, p.layout.events[kind], bounds.payloads, [store.getContext(id)]);
      if (!values.length) gaps.add("No caller sample for " + kind);
      for (const payload of values) {
        target.push({ atMs: now, event: { kind, ...(payload === undefined ? {} : { payload }) } });
      }
    }
    // Before a pump wins the race a caller can still arrive at either
    // side of a saved timer. A delayed pump can also cross a send cutoff.
    const boundaries = new Set([...current.timers.map(t => t.dueAtMs),
      ...current.pending.map(c => c.safeUntilMs).filter(t => t !== null)]);
    const races = [];
    for (const due of boundaries) {
      if (due <= now) continue;
      if (due > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
      if (due !== atMs) races.push({ atMs: due, pump: true });
      for (const time of [due - 1, due, due + 1]) {
        if (time <= now || time > bounds.elapsedMs) continue;
        for (const action of next) if (action.event) races.push({ ...action, atMs: time });
      }
    }
    return next.concat(later, races);
  }
  return {
    reopen, apply, snapshot, actions, close: () => store.close(),
    handles(action) {
      if (action.pump) return true;
      const source = machine.source.states[runner.getState(id).state.tag];
      return Object.hasOwn(source.on, action.event.kind) || source.defer.includes(action.event.kind);
    },
    privateState: () => ({
      state: runner.getState(id).state,
      nextAttempt: store.db.prepare("SELECT next_attempt_id FROM envelopes WHERE id=?").get(id).next_attempt_id,
      sequences: store.db.prepare("SELECT name,seq FROM sqlite_sequence ORDER BY name").all(),
    }),
    calls: () => effects?.calls ?? [],
  };
}
export class ExtraCall extends Error {}
export class NoPartial extends Error {}

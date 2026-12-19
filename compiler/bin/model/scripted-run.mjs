// A fresh runner for one script. Hold concurrent requests in the adapter
// until the script supplies an answer. Only the pump may fire timers, claim
// requests or deliver replies. No synthetic event bypasses store retirement.
import { setImmediate } from "node:timers/promises";
import { createRunner } from "../../../runtime/src/index.ts";
import { measuredStore } from "./measured-store.mjs";
import { requireThat } from "./load.mjs";

export async function scriptedRun({ machine, replayWriter }, script, { startMs = 0, witness, pause, id = "sample" } = {}) {
  requireThat(Number.isSafeInteger(startMs) && startMs >= 0, "Invalid simulation start");
  const outbox = witness?.outbox;
  const trace = [], calls = [], claims = [], emits = [], rounds = [], outstanding = new Map();
  // The runner can retire a claimed sibling before handing it off.
  // Retain the group as returned by SQLite, distinct from execSend.
  class ObservedStore extends measuredStore(claims,outbox) {
    // A pump joins all its adapters before reporting even the first
    // error. A sibling can still be live when this transaction aborts.
    dispatchEvent(machine,instance,event) {
      try { return super.dispatchEvent(machine,instance,event); }
      catch (e) {
        witness?.onDispatchError?.(e,event);
        throw e;
      }
    }
    claimPendingOutbox(...args) {
      witness?.beforeClaim?.();
      const group = super.claimPendingOutbox(...args);
      // The generation and lease are already durable. A worker can be
      // descheduled before executeClaim samples its dispatch clock.
      if (pause && group.some(c => c.attemptId === pause.attemptId)) {
        requireThat(group.length === 1 && pause.claimedAtMs === undefined &&
          Number.isSafeInteger(pause.untilMs) && pause.untilMs >= now, "Invalid pause after claim");
        pause.claimedAtMs = now;
        now = pause.untilMs;
      }
      return group;
    }
  }
  const stop = new Error("End of script");
  let now = startMs, handoff = 0, error, before, store, runner, boot = 0;
  function sampleWake(phase) {
    if (trace.length) witness?.wake?.sample(store,id,phase,[...outstanding.values()].map(r=>r.claim));
  }
  function open() {
    boot++;
    store = new ObservedStore({
      dbPath: witness?.dbPath ?? ":memory:",
      bootId: witness ? (witness.resume ? "resume-" : "replay-") + boot : "replay", nowMs: () => now,
      leaseDurationMs: witness?.leaseMs,
      onTrace({ phase, eventKind, stateTag, stateValue, deferred, nowMs, instanceId }) {
        if (witness) {
          requireThat(instanceId === id, "Unexpected second machine in a single-party replay");
          witness.states.push(stateValue === undefined ? { tag:stateTag } : { tag:stateTag, value:stateValue });
          // Read committed SQL before the pump can start another transaction.
          witness.afterCommit?.(store);
        }
        const event = phase === "Init" ? "init" : eventKind;
        const ignored = phase !== "Init" && !deferred && !Object.hasOwn(machine.source.states[before].on, event);
        trace.push({ phase, event, state: stateTag, atMs: nowMs, deferred, ignored });
        before = stateTag;
      },
      onTraceError(e) { error ??= e; },
    });
    if (witness?.resume) before = store.getState(id).state.tag;
    if (replayWriter) store.linkWriter(machine, replayWriter, () => { throw new Error("Outside the scripted prefix"); });
    runner = createRunner(machine, store, {
      execEmit(command) { emits.push(command); },
      execSend(claim) {
        requireThat(!outstanding.has(claim.attemptId), "SQLite repeated an active attempt");
        const next = now + handoff;
        requireThat(Number.isSafeInteger(next),"Adapter clock overflow");
        const { promise, resolve, reject } = Promise.withResolvers();
        outstanding.set(claim.attemptId, { claim, resolve, reject, sent: now });
        outbox?.invoke(claim,now);
        calls.push({ ...claim, atMs: now, ...(witness && {boot}) });
        // One atomic group can reach its adapters at different times.
        // Simulate bounded synchronous work before the callback returns.
        now = next;
        return promise;
      },
    });
  }
  const state = () => runner.getState(id).state;
  const check = () => { if (error) throw error; };
  function pump() {
    sampleWake("before-pump");
    rounds.push(runner.pump(id).catch(e => { if (e !== stop) error ??= e; }));
  }
  // Start a real round without supplying any adapter answer. A fresh
  // request remains held in execSend until the end of the script.
  async function pumpAt(atMs) {
    requireThat(Number.isSafeInteger(atMs) && atMs >= now,"Invalid pump time");
    now = atMs;
    const start = trace.length;
    pump();
    await setImmediate();
    check();
    sampleWake("pump");
    return trace.slice(start);
  }
  async function claim(events, setupMs = 0) {
    const requests = events.filter(e => e.attemptId && !e.kind.endsWith("::Expired"));
    if (requests.some(e => !outstanding.has(e.attemptId))) {
      const count = trace.length;
      requireThat(Number.isSafeInteger(setupMs) && setupMs >= 0, "Invalid adapter time");
      handoff = setupMs;
      try { pump(); } finally { handoff = 0; }
      await setImmediate();
      check();
      sampleWake("handoff");
      requireThat(trace.length === count, "A due timer or expiry intervened before the claim");
    }
    for (const event of requests) {
      const row = outstanding.get(event.attemptId)?.claim;
      requireThat(row?.kind === event.kind.split("::")[0] && row.claimGen === event.claimGen, "Different SQLite request");
    }
  }
  function due({ event, atMs }) {
    const timer = store.findDueTimers(id, atMs)[0];
    requireThat(timer?.name === event.kind && timer.dueAtMs === event.payload.at, "Different timer due in SQLite");
    return timer.timerId;
  }
  // Advance just one read to its second generation. SQLite, not the
  // script, chooses which abandoned work it can reclaim. A live sibling
  // remains reserved on this store even when its own lease expires.
  async function retryRead(event, atMs) {
    const { attemptId } = event;
    const held = outstanding.get(attemptId);
    if (!held?.claim.readonly || held.sent + held.claim.timeoutMs !== atMs) return;
    requireThat(held.claim.claimGen === 1 && now === held.sent && now + witness.leaseMs < atMs,
      "Cannot skew this generation by reclaiming the read");
    outstanding.delete(attemptId);
    held.reject(stop);
    await setImmediate();
    check();
    now += witness.leaseMs;
    const stale = store.findAbandonedDispatched(id, now);
    requireThat(stale.length === 1 && stale[0].attemptId === attemptId, "Expected one abandoned read");
    const next = { ...event, claimGen:2 };
    await claim([next]);
    requireThat(outstanding.get(attemptId)?.sent === now, "Read was not reclaimed");
    witness.reclaims.push({ attemptId, kind:held.claim.kind, atMs:now, leaseMs:witness.leaseMs });
    event.claimGen = 2;
  }
  // Pump one due alarm when the generated decision already refused
  // the transaction. Return the exact pump error to the caller once.
  // A later failure or trace error still propagates at finish().
  async function fireForRefusal(input) {
    check();
    requireThat(input.atMs>=now && input.event.timerId===due(input),"Expected the next due alarm");
    now=input.atMs;
    let waiting=true,rejected;
    sampleWake("before-pump");
    rounds.push(runner.pump(id).catch(e=>{
      if (waiting) rejected=e;
      else if (e!==stop) error??=e;
    }));
    await setImmediate();
    waiting=false;
    check();
    if (rejected) throw rejected;
    throw new Error("The alarm was not refused before the first handoff");
  }
  // One adapter can fail while its siblings are still executing. Reject
  // just that call. Recovery must discover exactly its abandoned write
  // after the real SQLite lease expires, without restarting this worker.
  async function abandonWrite(request,atMs) {
    const {claim,sent:sentAtMs}=request, {attemptId,claimGen,kind}=claim;
    const {leaseMs}=witness;
    const held=[...outstanding.values()].filter(x=>x!==request && store.ownsClaim(x.claim));
    const row=store.db.prepare("SELECT lease_until_ms AS due FROM outbox WHERE instance_id=? AND attempt_id=?")
      .get(id,attemptId);
    requireThat(held.length && !witness.abandoned && leaseMs>0 && row?.due===sentAtMs+leaseMs &&
      row.due<=atMs && !store.findAbandonedDispatched(id,now).length,"Need a live sibling and a recoverable lease");
    outstanding.delete(attemptId);
    request.reject(stop);
    await setImmediate();
    check();
    now=atMs;
    const stale=store.findAbandonedDispatched(id,now);
    requireThat(stale.length===1 && stale[0].attemptId===attemptId && stale[0].kind===kind &&
      stale[0].claimGen===claimGen && !stale[0].readonly && held.every(x=>store.ownsClaim(x.claim)),
      "Expected exactly one abandoned write");
    witness.abandoned={attemptId,kind,claimGen,sentAtMs,atMs,leaseMs,boot,siblings:held.map(x=>x.claim.attemptId)};
  }
  async function step(input) {
    const { atMs, event, init, claimAtMs } = input;
    requireThat(atMs >= now && (!init || atMs === startMs), "Unexpected simulated clock");
    // A queued group need not reach its adapters at commit time. Delay
    // the actual pump, never the timeout on an already claimed request.
    if (claimAtMs !== undefined) {
      requireThat(Number.isSafeInteger(claimAtMs) && now <= claimAtMs && claimAtMs <= atMs &&
        !init && event?.attemptId && !event.timerId && !event.kind.endsWith("::Expired") &&
        !outstanding.has(event.attemptId), "Invalid scheduled claim");
      now = claimAtMs;
    }
    const start = trace.length;
    let delivered = event;
    if (init) runner.create(id, init);
    else if (event.timerId || event.kind.endsWith("::Expired")) {
      now = atMs;
      if (event.timerId) delivered = { ...event, timerId: due(input) };
      pump();
      await setImmediate();
    } else if (event.attemptId) {
      await claim([event]);
      const request = outstanding.get(event.attemptId);
      if (claimAtMs !== undefined) requireThat(request.sent === claimAtMs, "Different adapter start time");
      const tag = event.kind.split("::")[1];
      if (witness && tag === "TimedOut" && witness.nextRead) {
        await retryRead(witness.nextRead, atMs);
        requireThat(outstanding.get(event.attemptId) === request && store.ownsClaim(request.claim),
          "Read retry disturbed a live sibling");
      }
      requireThat(atMs >= now, "Reply precedes the adapter handoff");
      const elapsed = atMs - request.sent;
      if (tag === "UncertainCrash" && !input.adapter) {
        requireThat(witness?.dbPath && !request.claim.readonly && store.ownsClaim(request.claim),
          "Need a durable claimed write for crash recovery");
        if (event.attemptId===witness.abandonAttempt) await abandonWrite(request,atMs);
        else {
          now = atMs;
          witness.reboots.push({ attemptId:event.attemptId, kind:request.claim.kind, atMs, boot });
          await finish();
          store.close();
          store = undefined;
          open();
          sampleWake("restart");
        }
        pump();
      } else {
        requireThat(tag === "TimedOut" ? elapsed === request.claim.timeoutMs : elapsed < request.claim.timeoutMs,
          "Reply time did not match the simulated timeout");
        now = atMs;
        sampleWake("before-reply");
        outstanding.delete(event.attemptId);
        request.resolve(event.payload === undefined ? { tag } : { tag, value: event.payload });
      }
      await setImmediate();
    } else {
      now = atMs;
      sampleWake("before-input");
      const result = runner.dispatch(id, event);
      if (witness) requireThat(result.accepted, "Caller event rejected");
    }
    check();
    sampleWake("step");
    const answer = init ? { init } : { event: delivered };
    if (claimAtMs !== undefined) answer.claimAtMs = claimAtMs;
    if (input.adapter) answer.adapter = true;
    return { steps: trace.slice(start), delivered: answer };
  }
  async function finish(lateAnswers = false) {
    for (const request of outstanding.values()) {
      if (lateAnswers) request.resolve({ tag: "TimedOut" });
      else request.reject(stop);
    }
    outstanding.clear();
    await Promise.all(rounds);
    sampleWake("release");
    check();
  }
  try {
    // Real binding for prefixes that stop before local handoff. Never
    // manufacture a local answer or attest evidence on behalf of a peer.
    open();
    return await script({ trace, calls, claims, outbox, emits, claim, pumpAt, due, fireForRefusal, state, get store() { return store; }, step, finish, wake: () => runner.wake(id) });
  } finally {
    try { await finish(); } finally { store?.close(); }
  }
}

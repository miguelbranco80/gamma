// Test instrumentation for a single instance. Observe decisions before
// serialization, committed steps after the transaction and the adapter's
// arguments at the actual call. Never write payloads to a shared artifact.
export function capture(instance, source, effects, nowMs) {
  const decisions = [], commits = [], calls = [];
  function observe(event, now, decision) {
    // A second defer while scanning the inbox can be a trial with no
    // committed trace step. Deferrals must not produce durable effects.
    const { outboxCmds, cancelledAttempts, transfers, timers, deferred, entered, nextState } = decision;
    if (transfers?.length) throw new Error("local transfers are outside this check");
    if (deferred) {
      if (outboxCmds.length || cancelledAttempts.length || timers.length || entered)
        throw new Error("unexpected work in a deferral");
    } else {
      decisions.push(structuredClone({ event, now, entered, state: nextState.tag,
        commands: outboxCmds, cancel: cancelledAttempts, timers }));
    }
    return decision;
  }
  const machine = {
    ...source,
    init(args, alloc, now, context) {
      return observe(null, now, source.init(args, alloc, now, context));
    },
    step(state, event, alloc, now, context, request) {
      return observe(structuredClone(event), now, source.step(state, event, alloc, now, context, request));
    },
  };
  return {
    machine,
    onTrace(step) {
      if (step.instanceId === instance && !step.deferred) {
        commits.push({ phase: step.phase, event: step.eventKind, state: step.stateTag,
          now: step.nowMs, active: step.activeOutboxKinds });
      }
    },
    effects: {
      ...effects,
      async execSend(claim) {
        const call = { after: commits.length, at: nowMs(), claim: structuredClone(claim) };
        calls.push(call);
        const result = await effects.execSend(claim);
        call.reply = structuredClone(result);
        return result;
      },
    },
    // Read the entire history, including rows settled or cancelled before
    // the last boot. Snapshot only when no pump or transaction is active.
    snapshot(store) {
      const rows = sql => store.db.prepare(sql).all(instance);
      const outbox = rows(`SELECT attempt_id, kind, payload_json, readonly, timeout_ms, safe_until_ms, claim_gen, status
        FROM outbox WHERE instance_id=? ORDER BY attempt_id`);
      const timers = rows(`SELECT timer_id, name, due_at_ms, status
        FROM timers WHERE instance_id=? ORDER BY timer_id`);
      return structuredClone({ instance, decisions, commits, calls, outbox, timers });
    },
  };
}

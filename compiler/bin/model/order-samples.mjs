// Can two eligible deliveries at one instant give different public results?
// Generated decisions propose prefixes. Only two real SQLite runs can
// supply a difference. An absent difference carries no universal claim.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { same, requireThat } from "./load.mjs";
import { actions, advance, starts } from "./decision-model.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { delta } from "./compare.mjs";
import { orderReplies } from "./order-replies.mjs";
import { scriptedRun } from "./scripted-run.mjs";

const bounds = {
  arguments: 4, payloads: 3, replay: 2, depth: 12, limit: 1500, elapsedMs: 30 * 86400000,
  scenarios: 32, differences: 6, proposals: 192, choices: 48, followups: 16,
};
const synthetic = e => /::(Expired|UncertainCrash|TimedOut)$/.test(e.kind);
const eventType = e => e.timerId ? "timer" : e.attemptId ? "reply" : "caller";
const isInputError = e => [ArithmeticError, ContractError, ProtocolError, RefinementError].some(kind => e instanceof kind);

// Keep the attempt and the answer together, even when two outstanding
// requests have the same operation. Pick events, never two outcomes of
// one request. Compare delivery with the original alarm, never a new one.
function* proposals(frame, available) {
  const timers = available.filter(t => t.event.timerId);
  const replies = available.filter(t => t.event.attemptId && !synthetic(t.event) && t.atMs === frame.now);
  const callers = available.filter(t => !t.event.timerId && !t.event.attemptId);
  for (const t of timers) {
    for (const c of callers) if (c.atMs === t.atMs) yield [t, c];
    for (const r of replies) {
      const command = frame.pending.find(p => p.attemptId === r.event.attemptId);
      if (frame.now + command.timeoutMs > t.atMs) yield [t, { ...r, atMs: t.atMs }];
    }
  }
  for (const [i, r] of replies.entries()) {
    for (const s of replies.slice(i + 1)) {
      if (r.event.attemptId !== s.event.attemptId) yield [r, s];
    }
  }
}

function plan(p, explored, gaps) {
  const queue = [], seen = new Set(), first = new Map(), more = [];
  function extend(frame, path, input) {
    let next;
    try { next = advance(p, frame, input); }
    catch (e) {
      if (!isInputError(e)) throw e;
      gaps.add(e.name);
      return;
    }
    if (!next.frame || next.observation.done) return;
    const key = JSON.stringify(next.frame);
    if (seen.has(key)) return;
    seen.add(key);
    queue.push({ frame: next.frame, path: [...path, input] });
  }
  for (const start of starts([p], bounds)) extend(undefined, [], start);
  outer: for (const { frame, path } of queue) {
    const inputs = [];
    for (const input of actions([p], [frame], bounds, gaps)) {
      if (inputs.length === bounds.choices) { gaps.add("choices"); break; }
      if (input.event.kind.endsWith("::UncertainCrash") ||
          (input.event.kind.endsWith("::TimedOut") && input.atMs === frame.now)) continue;
      inputs.push(input);
    }
    explored.prefixes++;
    const state = frame.state.tag;
    for (const pair of proposals(frame, inputs)) {
      const key = JSON.stringify([state, ...pair.map(t => t.event.kind)]);
      const proposal = { path, state, pair, frame };
      if (first.has(key)) more.push(proposal);
      else first.set(key, proposal);
      if (++explored.proposals === bounds.proposals) { gaps.add("proposals"); break outer; }
    }
    if (path.length > bounds.depth) { gaps.add("depth"); continue; }
    for (const input of inputs) {
      if (explored.tried >= bounds.limit) { gaps.add("limit"); break outer; }
      explored.tried++;
      extend(frame, path, input);
    }
  }
  return [...first.values(), ...more];
}

function live(run) {
  return run.store.db.prepare(`SELECT kind, payload_json, timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs,
    attempt_id AS attemptId, claim_gen AS claimGen, status
    FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY attempt_id`).all()
    .map(({ payload_json, ...v }) => ({ ...v, payload: JSON.parse(payload_json) }));
}

// Observe what a client can read and any commands still on the books.
// Private states can differ. A cancelled call may already be in flight.
function observe(p, run, pending = live(run)) {
  const state = run.state();
  const done = p.machine.terminalTags.has(state.tag);
  const views = Object.fromEntries(Object.entries(p.views).map(([name, view]) => [name, view(state)]));
  const result = done && (!Object.keys(views).length || state.tag === "Returned") ? state : undefined;
  const requests = pending.map(({ kind, timeoutMs, safeUntilMs, payload }) => ({ kind, timeoutMs, safeUntilMs, payload }));
  return { views, ...(result && { result }), done, requests, emits: run.emits.slice() };
}

// Two equal views can hide different data or even a different FIFO
// in the same state. Use the stored rows to propose the next input.
function storedFrame(run, now, pending) {
  const { db } = run.store;
  const { context_json, next } = db.prepare("SELECT context_json, next_attempt_id AS next FROM envelopes").get();
  const timers = db.prepare(`SELECT timer_id AS timerId, name, due_at_ms AS due
    FROM timers WHERE status='Active' ORDER BY due, timerId`).all();
  const deferred = db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all();
  return { now, pending, timers, deferred, state: run.state(), context: JSON.parse(context_json), next };
}

function* followups(p, a, b, gaps) {
  const timers = same(a.timers, b.timers) ? a.timers : [];
  const pending = a.pending.filter((c, i) => same(c, b.pending[i]));
  if (pending.length < a.pending.length) gaps.add("unmatched follow-up request");
  if (timers.length < a.timers.length || timers.length < b.timers.length) gaps.add("unmatched follow-up timer");
  const frames = [a, b].map(f => ({ ...f, pending, timers }));
  let choices = 0;
  for (const { atMs, event } of actions([p, p], frames, bounds, gaps)) {
    if (++choices > bounds.choices) { gaps.add("choices"); break; }
    if (synthetic(event)) continue;
    // actions numbers alarms from one, even when earlier alarms retired.
    const timerId = event.timerId && timers[event.timerId - 1].timerId;
    yield { atMs, event: timerId ? { ...event, timerId } : event };
  }
}

export function replay(p, { path, state, pair, inspect }, reverse, followup) {
  return scriptedRun(p, async run => {
    for (const input of path) {
      const { steps } = await run.step(input);
      requireThat(steps[0]?.event === (input.event?.kind ?? "init"), "Different prefix event");
    }
    requireThat(run.state().tag === state, "Different prefix state");
    await run.claim(pair.map(t => t.event));
    const ready = pair.map(t => t.event.timerId ? { ...t, event: { ...t.event, timerId: run.due(t) } } : t);
    const common = {
      state: run.state(), trace: run.trace.slice(), calls: run.calls.slice(), inputs: ready,
      observation: observe(p, run), timers: run.store.findDueTimers("sample", Number.MAX_SAFE_INTEGER),
    };
    const steps = [];
    for (const input of reverse ? ready.toReversed() : ready) {
      const { event } = input;
      if (event.timerId && run.store.db.prepare("SELECT status FROM timers WHERE timer_id=?")
          .get(event.timerId)?.status === "Cancelled") {
        requireThat(steps.length === 1, "Timer was never ready");
        steps.push({ event, status: "cancelled" });
        continue;
      }
      const { steps: committed, delivered } = await run.step(input);
      requireThat(same(event, delivered.event), "Another alarm took the place of the original");
      const hit = committed[0];
      if (hit) requireThat(hit.event === event.kind, "Different event in SQLite");
      else {
        requireThat(steps.length === 1 && !event.timerId, "First delivery did not commit");
        if (event.attemptId) {
          const row = run.store.db.prepare("SELECT status, claim_gen FROM outbox WHERE attempt_id=?").get(event.attemptId);
          requireThat(row?.status === "Cancelled" && row.claim_gen === event.claimGen, "Reply did not retire a live claim");
        } else requireThat(p.machine.terminalTags.has(run.state().tag), "Caller did not commit");
      }
      const status = !hit ? event.attemptId ? "retired" : "already finished"
        : hit.deferred ? "deferred" : hit.ignored ? "ignored" : "handled";
      steps.push({ event, status, committed });
    }
    if (!followup) await run.finish();
    const pending = live(run);
    const outcome = observe(p, run, pending);
    const original = {
      common, outcome, steps, calls: run.calls.slice(common.calls.length),
      frame: outcome.done ? undefined : storedFrame(run, pair[0].atMs, pending),
    };
    inspect?.(run,original);
    if (!followup) return original;

    requireThat(same(original, followup.expected), "The pair changed during follow-up replay");
    const { event, atMs } = followup.input;
    const { delivered, steps: committed } = await run.step(followup.input);
    await run.finish();
    requireThat(same(event, delivered.event) && committed[0]?.phase === "Step" &&
      committed[0].event === event.kind && committed[0].atMs === atMs &&
      committed.slice(1).every(s => s.phase === "Replay"), "Different follow-up in SQLite");
    let request;
    if (event.attemptId) {
      request = run.calls.find(c => c.attemptId === event.attemptId && c.claimGen === event.claimGen);
      const row = run.store.db.prepare("SELECT status, claim_gen, payload_json FROM outbox WHERE attempt_id=?").get(event.attemptId);
      requireThat(request && row?.status === "Settled" && row.claim_gen === event.claimGen &&
        same(request.payload, JSON.parse(row.payload_json)), "Different follow-up claims");
    }
    return { common, steps, outcome: observe(p, run), calls: run.calls.slice(common.calls.length), committed, request };
  }, { startMs: path[0]?.atMs ?? 0 });
}

export async function orderSamples(compiler, file, out) {
  const explored = { prefixes: 0, tried: 0, proposals: 0, compared: 0, skipped: 0, different: 0,
    followups: 0, skippedFollowups: 0, differentFollowups: 0 };
  const result = {
    status: "unverified", bounds, explored, differences: [],
    scope: "A fresh SQLite instance per run with runtime guards, a simulated clock and hypothetical answers. " +
      "Compare two pending replies or a due timer with a caller or reply. Compare views, terminal results, emits and live requests just after the pair. " +
      "For equal unfinished observations, sample one further shared caller, alarm or ordinary reply when stored data differs. Further work can change a view. " +
      "No claim that an order is wrong or all schedules agree. No crash or local peer.",
  };
  const gaps = new Set();
  try {
    const p = await enforcedProgram(compiler, file);
    requireThat(!p.machine.local, "A bound local peer is needed for order replay.");
    let scripts, sampleError;
    try { scripts = plan(p, explored, gaps); }
    catch (e) {
      if (!e.message.startsWith("No valid sample for ")) throw e;
      gaps.add("missing typed samples");
      sampleError = e;
      scripts = [];
    }
    const plain = await enforcedProgram(compiler, file, p);
    const reported = new Set(), later = [];
    function record({ state, pair, path, source }, a, b, change, followup) {
      const key = JSON.stringify([state, change.path, ...pair.map(t => t.event.kind).sort(), followup?.event.kind]);
      if (reported.has(key)) return;
      reported.add(key);
      if (result.differences.length === bounds.differences) { gaps.add("differences"); return; }
      result.differences.push({
        state, atMs: pair[0].atMs, kind: pair.map(t => eventType(t.event)).join("-"), path,
        calls: a.common.calls, change, before: a.steps, after: b.steps, ...(followup && { followup }), ...(source && {source}),
        outcomes: [a.outcome, b.outcome], furtherCalls: [a.calls, b.calls], replayed: true,
      });
    }
    for (const candidate of scripts) {
      if (explored.compared + explored.skipped >= bounds.scenarios) { gaps.add("scenarios"); break; }
      let a, b;
      try {
        a = await replay(plain, candidate, false);
        b = await replay(plain, candidate, true);
        requireThat(same(a.common, b.common), "The starting executions differ");
      } catch (error) {
        explored.skipped++;
        gaps.add(isInputError(error) ? error.name : error.message);
        continue;
      }
      explored.compared++;
      const change = delta(a.outcome, b.outcome);
      if (change) {
        explored.different++;
        record(candidate, a, b, change);
      } else if (!a.outcome.done && !same(a.frame, b.frame)) later.push({ candidate, a, b });
    }

    // Keep the original pair budget and reports intact. Try a fresh pair
    // of databases for each further input, including rejected attempts.
    outer: for (const { candidate, a, b } of later) {
      for (const input of followups(plain, a.frame, b.frame, gaps)) {
        if (explored.followups + explored.skippedFollowups >= bounds.followups) { gaps.add("followups"); break outer; }
        let x, y;
        try {
          x = await replay(plain, candidate, false, { input, expected: a });
          y = await replay(plain, candidate, true, { input, expected: b });
          requireThat(same(x.request, y.request), "Different follow-up claims");
        } catch (error) {
          explored.skippedFollowups++;
          gaps.add(isInputError(error) ? error.name : error.message);
          continue;
        }
        explored.followups++;
        const change = delta(x.outcome, y.outcome);
        if (!change) continue;
        explored.differentFollowups++;
        record(candidate, x, y, change, {
          ...input, immediate: a.outcome, ...(x.request && { request: x.request }), committed: [x.committed, y.committed],
        });
      }
    }
    const check = await orderReplies(compiler,file,plain,scripts,replay,result,record,out);
    if (check) result.orderCheck = check;
    const compared = check?.explored.compared || check?.requests?.explored.compared;
    if (sampleError && !compared) throw sampleError;
    result.status = explored.compared || compared ? "sampled" : "unreached";
  } catch (e) { result.error = e.message; }
  return { ...result, gaps: [...gaps] };
}

// Can two eligible deliveries at one instant give different public results?
// Generated decisions propose prefixes. Only two real SQLite runs can
// supply a difference. An absent difference carries no universal claim.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { same, requireThat } from "./load.mjs";
import { actions, advance, starts } from "./decision-model.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { delta } from "./compare.mjs";
import { scriptedRun } from "./scripted-run.mjs";

const bounds = {
  arguments: 4, payloads: 3, replay: 2, depth: 12, limit: 1500, elapsedMs: 30 * 86400000,
  scenarios: 32, differences: 6, proposals: 192, choices: 48,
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
      const proposal = { path, state, pair };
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

// Observe what a client can read and any commands still on the books.
// Private states can differ. A cancelled call may already be in flight.
function observe(p, run) {
  const state = run.state();
  const done = p.machine.terminalTags.has(state.tag);
  const views = Object.fromEntries(Object.entries(p.views).map(([name, view]) => [name, view(state)]));
  const result = done && (!Object.keys(views).length || state.tag === "Returned") ? state : undefined;
  const requests = run.store.db.prepare(`SELECT kind, payload_json, timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs
    FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY attempt_id`).all()
    .map(({ payload_json, ...v }) => ({ ...v, payload: JSON.parse(payload_json) }));
  return { views, ...(result && { result }), done, requests, emits: run.emits.slice() };
}

function replay(p, { path, state, pair }, reverse) {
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
      observation: observe(p, run),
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
    await run.finish();
    return { common, outcome: observe(p, run), steps, calls: run.calls.slice(common.calls.length) };
  });
}

export async function orderSamples(compiler, file) {
  const explored = { prefixes: 0, tried: 0, proposals: 0, compared: 0, skipped: 0, different: 0 };
  const result = {
    status: "unverified", bounds, explored, differences: [],
    scope: "One fresh SQLite instance with runtime guards, a simulated clock and hypothetical answers. " +
      "Compare two pending replies or a due timer with a caller or reply. Compare views, terminal results, emits and live requests just after the pair. Further work can change a view. " +
      "No claim that an order is wrong or all schedules agree. No crash or local peer.",
  };
  const gaps = new Set();
  try {
    const p = await enforcedProgram(compiler, file);
    requireThat(!p.machine.local, "A bound local peer is needed for order replay.");
    const scripts = plan(p, explored, gaps);
    if (!scripts.length) return { ...result, status: "unreached", gaps: [...gaps] };
    const plain = await enforcedProgram(compiler, file, p);
    const reported = new Set();
    for (const candidate of scripts) {
      if (explored.compared + explored.skipped >= bounds.scenarios) { gaps.add("scenarios"); break; }
      const { pair, path, state } = candidate;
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
      if (!change) continue;
      explored.different++;
      const key = JSON.stringify([state, change.path, ...pair.map(t => t.event.kind).sort()]);
      if (reported.has(key)) continue;
      reported.add(key);
      if (result.differences.length === bounds.differences) { gaps.add("differences"); continue; }
      result.differences.push({
        state, atMs: pair[0].atMs, kind: pair.map(t => eventType(t.event)).join("-"), path,
        calls: a.common.calls, change, before: a.steps, after: b.steps,
        outcomes: [a.outcome, b.outcome], furtherCalls: [a.calls, b.calls], replayed: true,
      });
    }
    result.status = explored.compared ? "sampled" : "unreached";
  } catch (e) { result.error = e.message; }
  return { ...result, gaps: [...gaps] };
}

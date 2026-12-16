// Count durable issues, including attempts already settled or cancelled.
// A sixth queued command is different from a sixth adapter call. Neither
// shows that a recipient applied six payments.
import { scriptedRun } from "./scripted-run.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { delta } from "./compare.mjs";

const command = ({ attemptId, kind, payload, readonly, timeoutMs, safeUntilMs }) =>
  ({ attemptId, kind, payload: payload ?? null, readonly: !!readonly, timeoutMs, safeUntilMs: safeUntilMs ?? null });

function outbox(run) {
  return run.store.db.prepare(`SELECT attempt_id AS attemptId, kind, payload_json, readonly,
      timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs, status, claim_gen AS claimGen
    FROM outbox ORDER BY attempt_id`).all().map(({ payload_json, readonly, ...r }) =>
      ({ ...r, readonly: !!readonly, payload: JSON.parse(payload_json) }));
}

async function record(p, run, step, expected, operation) {
  const delivered = await commitStep(run, step);
  expected.push(...step.queued.flat().map(command));
  const rows = outbox(run);
  requireThat(same(rows.map(command), expected), "SQLite queue differs from generated requests");
  // A correct row alone cannot establish the budget seen by a simulated adapter.
  const issued = new Map(expected.map(c => [c.attemptId,c]));
  requireThat(run.calls.every(c => same(command(c),issued.get(c.attemptId))),
    "Adapter request differs from issued command");
  const requests = rows.filter(r => r.status === "Pending" || r.status === "Dispatched")
    .map(({ kind, payload, readonly, timeoutMs, safeUntilMs }) => ({ kind, payload, readonly, timeoutMs, safeUntilMs }));
  const state = run.state(), done = p.machine.terminalTags.has(state.tag);
  const views = Object.fromEntries(Object.entries(p.views).map(([name, view]) => [name, view(state)]));
  const result = done && (!Object.keys(views).length || state.tag === "Returned") ? state : undefined;
  const timers = run.store.db.prepare("SELECT name, due_at_ms AS dueAtMs FROM timers WHERE status='Active' ORDER BY timer_id").all();
  const observation = { done, views, ...(result && { result }), requests, emits: run.emits.slice(),
    timers, deferred: step.steps[0].deferred };
  return { delivered, state: state.tag, count: rows.filter(r => r.kind === operation).length, observation };
}

async function baseline(previous, path, actual, operation) {
  return scriptedRun(previous, async run => {
    const expected = [];
    let frame, count = 0;
    for (const [index, { input }] of path.entries()) {
      const proposal = decision(previous, frame, input);
      requireThat(proposal.frame, "Previous build rejected a proposed input");
      frame = proposal.frame;
      const before = await record(previous, run, { input, ...proposal }, expected, operation);
      const after = actual[index];
      requireThat(same(before.delivered, after.delivered), "Different delivered inputs in the two SQLite runs");
      count = before.count;
      const difference = delta(before.observation, after.observation);
      if (difference) {
        const change = { ...difference, sharedInputs: index + 1, atMs: input.atMs, event: input.event?.kind ?? "init",
          previousState: before.state, currentState: after.state, previousCount: count, currentCount: after.count };
        return { status: "changed", count, trace: run.trace, change };
      }
    }
    return { status: "matched", count, trace: run.trace };
  });
}

export async function confirmBound(previous, current, path, { operation, previousLimit }) {
  const { actual, ...run } = await scriptedRun(current, async runner => {
    const expected = [], actual = [];
    for (const step of path) actual.push(await record(current, runner, step, expected, operation));
    const requests = outbox(runner).filter(row => row.kind === operation);
    requireThat(requests.length > previousLimit, "SQLite stayed within the previous bound");
    const calls = runner.calls.filter(c => c.kind === operation);
    return { actual, requests, calls, count: requests.length, trace: runner.trace };
  });
  // Stopping after the first shared difference is essential. A later
  // answer or timer can be available in only one of the two releases.
  let old;
  try { old = await baseline(previous, path, actual, operation); }
  catch (e) { old = { status: "unreplayed", reason: e.message }; }
  const { change, ...prior } = old;
  return { ...run, status: change ? "changed" : "exceeded", previous: prior, change };
}

// The product search has no distinguished operation or numeric bound.
// Compare the public observation after each committed shared input.
export async function comparePath(previous, current, path) {
  const actual = await scriptedRun(current, async run => {
    const expected = [], records = [];
    for (const step of path) records.push(await record(current, run, step, expected));
    return records;
  });
  const { change } = await baseline(previous, path, actual);
  if (!change) return;
  const { previousCount, currentCount, ...delta } = change;
  const inputs = actual.slice(0,change.sharedInputs).map(({ delivered },i) => ({ ...delivered, atMs:path[i].input.atMs }));
  return { ...delta, inputs };
}

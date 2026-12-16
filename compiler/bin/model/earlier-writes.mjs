// A separate delivery question about ONE handled input. The existing
// field implications concern only commands newly queued from that point.
import { requireThat, same } from "./load.mjs";
import { examples } from "./sample-values.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { eligible, retryBeforeReply, setupMs } from "./earlier-retries.mjs";

const bounds = { schedules: 12, payloads: 3, setupMs };

// Every successful route, including one taken by FIFO replay, is present
// in this plan. Ignore predicates and explicit cancellations. Both can
// only reduce the set of surviving requests. Enter cancels old work even
// when the state tag stays the same.
function exclusions(plan, machine) {
  const routes = plan.handlers.flatMap(h => h.routes.map(r => ({ h, r })));
  const stable = routes.every(({ h, r }) => r.entered || r.to === h.from);
  // At most one live remote attempt by induction. On stay, one new call
  // requires retiring the only live one. A local answer cannot do that.
  const remote = e => machine.inputs.replies.has(e) && e !== machine.local?.reply;
  const single = !Object.values(machine.source.states).some(s => s.defer.some(remote)) &&
    routes.every(({ h, r }) => r.sends.filter(s => s.kind !== "local").length <=
      (h.from === null || r.entered || remote(h.event) ? 1 : 0));
  return ({ h, row }) => {
    if (h.routes.every(r => r.entered)) return "enter";
    if (stable && !routes.some(({ r }) => r.to === h.from && r.sends.some(s => s.operation === row.operation)))
      return "noIncomingWrite";
    if (single && remote(h.event)) return "oneLiveCall";
  };
}

// Try the actual prefix, then one additional caller input, including a
// submission that can be deferred and processed by an earlier re-entry.
function* schedules(p, sample, kinds) {
  const path = sample.inputs.slice(0, sample.anchor + 1);
  yield path;
  for (let i = 1; i < path.length; ++i) for (const kind of kinds) {
    for (const payload of examples(p, p.layout.events[kind], bounds.payloads)) {
      const event = payload === undefined ? { kind } : { kind, payload };
      yield path.toSpliced(i, 0, { atMs: path[i-1].atMs, event });
    }
  }
}

async function replay(p, row, sample, inputs) {
  return scriptedRun(p, async run => {
    const shifted = !inputs && await retryBeforeReply(run,row,sample);
    if (!inputs && !shifted) return;
    inputs ??= shifted.inputs;
    const { db } = run.store, anchor = inputs.at(-1), answer = anchor.event, id = sample.write.instanceId;
    const attempts = db.prepare(`SELECT attempt_id AS attemptId, claim_gen AS claimGen, payload_json AS body,
      timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs
      FROM outbox WHERE instance_id=? AND status=? AND readonly=0 AND kind=? ORDER BY attempt_id`);
    const writes = status => attempts.all(id,status,row.operation);
    const ready = db.prepare("SELECT 1 FROM outbox WHERE instance_id=? AND kind=? AND attempt_id=? AND status='Pending'");
    if (!shifted) for (const input of inputs.slice(0,-1)) {
      const { steps } = await run.step(input);
      requireThat(steps[0]?.event === (input.event?.kind ?? "init"), "Different prefix");
      // Start the selected request as soon as possible. Hold its answer
      // in the adapter while a caller can queue an unrelated write.
      if (row.request && ready.get(id,row.request,answer.attemptId)) await run.claim([answer]);
    }
    const request = row.request && run.calls.find(c => c.kind === row.request &&
      c.attemptId === answer.attemptId && c.claimGen === answer.claimGen);
    if (row.request && (!request || !same(request.payload,sample.request.payload))) return;
    if (run.state().tag !== row.receivedIn || answer.kind !== row.event) return;
    const before = writes("Pending");
    if (!before.length) return;
    const handledAt = run.trace.length;
    const { steps } = await run.step(anchor);
    const [step] = steps;
    if (steps.length !== 1 || step.event !== row.event || step.deferred || step.ignored) return;
    const after = writes("Pending");
    const kept = after.find(a => before.some(b => same(a,b)));
    if (!kept || (shifted && shifted.timing.retry !== kept.attemptId)) return;
    const index = run.calls.length;
    await run.claim([{ kind:row.operation, attemptId:kept.attemptId, claimGen:kept.claimGen + 1 }]);
    const dispatched = writes("Dispatched");
    const calls = run.calls.slice(index).filter(c => c.kind === row.operation).map(call => {
      const saved = after.find(a => a.attemptId === call.attemptId);
      requireThat(saved && call.instanceId === id && call.readonly === false && saved.claimGen + 1 === call.claimGen &&
        dispatched.some(d => same({ ...d },{ ...saved,claimGen:call.claimGen })) &&
        saved.timeoutMs === call.timeoutMs && saved.safeUntilMs === call.safeUntilMs &&
        same(JSON.parse(saved.body),call.payload), "Adapter differs from the saved attempt");
      return { ...call, queuedBefore: before.some(b => same(saved,b)) };
    });
    requireThat(calls.some(c => c.queuedBefore), "No earlier handoff");
    return { inputs, ...(request && { request }), ...(shifted && {timing:shifted.timing}), trace:run.trace, handledAt,
      pendingBefore:before.map(r => r.attemptId), pendingAfter:after.map(r => r.attemptId), calls };
  });
}

async function observe(plan, p, row) {
  const sample = row.example ?? row.pairs?.[0]?.before;
  if (!sample || !p || p.writerTrials) return { status:"open", reason:"No standalone exchange prefix" };
  const kinds = plan.handlers.filter(h => plan.callers.includes(h.event) &&
    h.routes.some(r => r.sends.some(s => s.operation === row.operation))).map(h => h.event);
  const gaps = new Set();
  let tried = 0, example;
  for (const inputs of schedules(p,sample,new Set(kinds))) {
    if (tried >= bounds.schedules) { gaps.add("schedules"); break; }
    tried++;
    try {
      const hit = await replay(p,row,sample,inputs);
      if (!hit) continue;
      example ??= hit;
      const old = hit.calls.find(c => c.queuedBefore);
      if (hit.calls.some(c => !c.queuedBefore && !same(c.payload,old.payload))) {
        example = hit;
        break;
      }
    } catch (e) { gaps.add(e.message.slice(0,160)); }
  }
  if (!example && tried < bounds.schedules && eligible(row)) {
    tried++;
    try { example = await replay(p,row,sample); }
    catch (e) { gaps.add(e.message.slice(0,160)); }
  }
  return { status:example ? "observed" : "open", tried, gaps:[...gaps], ...(example && { example }) };
}

export async function earlierWrites(plan, machine, p, groups, retireOnly) {
  const exclude = exclusions(plan,machine);
  for (const g of groups) {
    const basis = exclude(g) ?? (retireOnly?.has(g) ? "onlyLiveOnRoute" : undefined);
    try { g.row.earlierWrite = basis ? { status:"excluded", basis } : await observe(plan,p,g.row); }
    catch (e) { g.row.earlierWrite = { status:"open", reason:e.message.slice(0,160) }; }
  }
  return { bounds, scope:"Same write operation on one fresh instance. Could a Pending write queued before handling this input survive it? " +
    "A witness reaches a scripted adapter afterward. The two-adapter experiment allows staggered starts and overlapping pumps. " +
    "Excludes already dispatched calls, restarts, other instances and recipient effects." };
}

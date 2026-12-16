// The source pass can suggest a comparison, but two different expressions
// need not produce different values. Look for a short synthetic history,
// then check the actual claim and pre-reply state in a fresh SQLite store.
import { ArithmeticError, ContractError, ProtocolError, RefinementError, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { actions, advance, starts } from "./decision-model.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { depth: 8, limit: 1024, replays: 16, arguments: 6, payloads: 3, replay: 2, elapsedMs: 86400000 };
const rows = report => (report?.requestSources?.releases ?? []).flatMap(({ reply, resource, risks }) =>
  (risks ?? []).map(r => ({ reply, resource, ...r })));
const label = ({ reply, resource, state, closeLine, field, argument }) =>
  ({ reply, resource, state, closeLine, field, argument });

function difference(r, state, event, command) {
  if (event.kind !== r.reply || state.tag !== r.state || command?.kind !== r.reply.split("::")[0]) return;
  const issued = command.payload[r.payloadKey];
  const closed = r.savedPath.reduce((v, k) => v && Object.hasOwn(v, k) ? v[k] : undefined, state.value);
  if (typeof issued !== typeof closed || issued === closed ||
      !["number", "string", "boolean"].includes(typeof issued)) return;
  return { issued, closed };
}

function replay(machine, r, trace) {
  let now = 0;
  const id = "sample";
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "fresh", nowMs: () => now });
  try {
    store.createInstance(machine, id, trace[0].init);
    const claims = new Map();
    const actual = [trace[0]];
    for (const input of trace.slice(1)) {
      now = input.atMs;
      const event = { ...input.event };
      if (event.timerId !== undefined) {
        const timer = store.findDueTimers(id, now).find(t => t.name === event.kind && t.dueAtMs === event.payload.at);
        if (!timer) return;
        event.timerId = timer.timerId;
      }
      if (event.attemptId !== undefined) {
        for (const c of store.claimPendingOutbox(id, now, machine.protocol.command)) claims.set(c.attemptId, c);
        const c = claims.get(event.attemptId);
        if (!c || c.claimGen !== event.claimGen || c.kind !== event.kind.split("::")[0]) return;
      }
      actual.push({ atMs: now, event });
      const last = actual.length === trace.length;
      const claim = claims.get(event.attemptId);
      const values = last && difference(r, store.getState(id).state, event, claim);
      const step = store.dispatchEvent(machine, id, event);
      if (!step.accepted || step.duplicate) return;
      if (!values || step.deferred) continue;
      // All earlier requests in the batch were claimed before the answer.
      // The next pending row, if any, was queued while handling that answer.
      const next = store.db.prepare(`SELECT attempt_id, payload_json FROM outbox
        WHERE instance_id = ? AND status = 'Pending' AND kind = ? ORDER BY attempt_id LIMIT 1`)
        .get(id, claim.kind);
      return { ...label(r), attemptId: claim.attemptId, claimGen: claim.claimGen, ...values,
        nextState: step.state.tag, trace: actual,
        ...(next && { next: { attemptId: next.attempt_id, issued: JSON.parse(next.payload_json)[r.payloadKey] } }) };
    }
  } finally { store.close(); }
}

async function search(compiler, file, pending, result) {
  const p = await program(compiler, file);
  if (p.machine.local) return "Local calls need a peer";
  let plain;
  const queue = [{ trace: [] }], seen = new Set(), truncated = new Set();
  for (const { frame, trace } of queue) {
    const seeds = frame ? actions([p], [frame], bounds, truncated) : starts([p], bounds);
    for (const input of seeds) {
      if (result.tried >= bounds.limit || result.replays >= bounds.replays) return "Sample limit reached";
      result.tried++;
      // No synthetic crash or expiry. Those require a different environment.
      if (/::(UncertainCrash|Expired)$/.test(input.event?.kind)) continue;
      try {
        const next = advance(p, frame, input);
        if (!next.frame) continue;
        const event = input.event;
        if (event?.attemptId !== undefined) {
          const request = frame.pending.find(c => c.attemptId === event.attemptId);
          for (const r of pending) {
            if (!difference(r, frame.state, event, request)) continue;
            if (result.replays >= bounds.replays) return "Replay limit reached";
            // Build again without probes. program checks the source digest
            // and retains all executable guards in both builds.
            plain ??= await program(compiler, file, p);
            result.replays++;
            const witness = replay(plain.machine, r, [...trace, input]);
            if (!witness) continue;
            result.witnesses.push(witness);
            pending.delete(r);
            if (!pending.size) return;
          }
        }
        if (next.observation.done || trace.length >= bounds.depth) continue;
        const key = JSON.stringify(next.frame);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({ frame: next.frame, trace: [...trace, input] });
      } catch (error) {
        if (!(error instanceof ArithmeticError || error instanceof ProtocolError ||
              error instanceof RefinementError || error instanceof ContractError)) throw error;
      }
    }
  }
  return "No accepted replay with differing values within the sample bounds";
}

export async function releaseWitnesses(compiler, file, report) {
  const result = { status: "sampled", bounds, tried: 0, replays: 0, witnesses: [], uncovered: [],
    scope: "Synthetic inputs and replies. Each witness pairs the SQLite claim for an accepted reply with the saved field of an unconditional close. No recipient or business rule is checked." };
  const pending = new Set();
  for (const r of rows(report)) {
    if (!r.savedPath) result.uncovered.push({ ...label(r), reason: "No unconditional saved field" });
    else if (pending.size >= bounds.replays) result.uncovered.push({ ...label(r), reason: "Candidate limit reached" });
    else pending.add(r);
  }
  if (pending.size) {
    let reason;
    try { reason = await search(compiler, file, pending, result); }
    catch (error) { reason = "Replay unavailable. " + error.message.slice(0, 160); }
    for (const r of pending) result.uncovered.push({ ...label(r), reason });
  }
  if (result.uncovered.length) result.status = "uncovered";
  else if (!result.witnesses.length) result.status = "not-applicable";
  return result;
}

export function printReleaseRisks(report, result) {
  const risks = rows(report);
  if (!risks.length) return;
  console.log("  Check whether the request and closed job should match. No identity key was declared for these replies.");
  const value = v => JSON.stringify(v)?.slice(0, 80) ?? "(missing)";
  for (const r of risks.slice(0, 4)) {
    const via = r.viaStay ? " after stay L" + r.viaStay : "";
    console.log("   ", r.sendEvent, "L" + r.sendLine, "uses", r.requestSource.slice(0, 80), "for request." + r.argument + ".",
      r.reply, "in", r.state, "L" + r.closeLine + via, "closes", r.resource + "." + r.field, "from", r.handleSource.slice(0, 80));
    const w = result?.witnesses.find(w => w.reply === r.reply && w.state === r.state && w.closeLine === r.closeLine &&
      w.field === r.field && w.argument === r.argument);
    if (!w) continue;
    console.log("      SQLite sample", w.trace.map(t => t.event?.kind ?? "start").join(" → ") + ".",
      "Attempt", w.attemptId, "sent", value(w.issued) + ".", "Saved", r.resource + "." + r.field, "was", value(w.closed) + ".",
      w.next ? "Queued " + value(w.next.issued) + " next." : "");
  }
  if (risks.length > 4) console.log("   ", risks.length - 4, "more comparisons in --json");
  if (result?.uncovered.length) console.log("   ", result.uncovered.length, "without a replayed difference. See --json.");
}

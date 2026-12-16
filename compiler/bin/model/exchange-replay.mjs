// Confirm both ends in an ordinary generated program with guards and a
// fresh SQLite store. No request, attempt, reply or timer enters through
// a low-level dispatch. No local answer is invented.
import { ContractError } from "../../../runtime/src/index.ts";
import { advance } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { scriptedRun } from "./scripted-run.mjs";

function claimed(calls, command) {
  const row = calls.find(x => x.attemptId === command.attemptId);
  requireThat(row && row.kind === command.kind && row.claimGen === 1 && same(row.payload, command.payload),
    "Different adapter request");
  return row;
}

async function confirm(p, trace, anchor, source, target) {
  return scriptedRun(p, async run => {
    const inputs = [];
    for (const { input, next } of trace) {
      const { steps, delivered } = await run.step(input);
      const [step] = steps;
      requireThat(steps.length === 1 && !step.deferred && !step.ignored && step.state === next &&
        step.event === (input.event?.kind ?? "init") && step.atMs === input.atMs, "Different committed prefix");
      inputs.push({ atMs: input.atMs, ...delivered });
    }
    const request = source && claimed(run.calls, source);
    // Pump a newly queued target through the same command validator and
    // adapter path as the earlier request. This may reject the prefix if
    // an expiry intervenes. The target does not receive a synthetic answer.
    await run.claim([{ kind: target.kind, attemptId: target.attemptId, claimGen: 1 }]);
    const write = claimed(run.calls, target);
    return { inputs, anchor, ...(request && { request }), answer: inputs[anchor].event, write,
      others: run.calls.filter(x => x !== request && x !== write) };
  });
}

export async function replayExchange(p, g, proposal, bounds, stats, gaps) {
  const { steps, anchor, issue, inputs: fixed } = proposal;
  const length = fixed?.length ?? steps.length;
  if (!length || length > bounds.steps) return;
  async function visit(previous, index, trace, source) {
    const step = steps?.[index];
    if (step && (previous?.state.tag ?? null) !== step.from) return;
    const inputs = fixed ? [fixed[index]] : inputsFor(p, step, previous, gaps);
    if (!fixed && !index && proposal.alternatives)
      inputs.push(...inputsFor(p,{ ...step, fields: { now:0 } },previous,gaps));
    if (!inputs.length) gaps.add("no matching input");
    for (const input of inputs) {
      if (stats.decisions >= bounds.decisions || stats.replays >= bounds.replays) {
        gaps.add("execution budget"); return;
      }
      if (!Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
      if (!valid(p,input)) { stats.rejected++; continue; }
      stats.decisions++;
      let next;
      try { next = advance(p,previous,input).frame; }
      catch (e) {
        if (e instanceof ContractError) { stats.guarded++; continue; }
        if (!fault(e)) throw e;
        stats.rejected++; continue;
      }
      if (!next || (step && next.state.tag !== step.to) || next.waiting || next.deferred.length) continue;
      let selected = source;
      if ((fixed || index === anchor) && input.event?.kind === g.row.event && previous.state.tag === g.row.receivedIn) {
        const request = previous.pending.find(c => c.attemptId === input.event.attemptId);
        if (request?.kind !== g.row.request) continue;
        if (issue !== undefined && (request.attemptId < trace[issue].first || request.attemptId >= trace[issue].limit)) continue;
        selected = { index, request };
      }
      const path = [...trace,{ input, next: next.state.tag, first: previous?.next ?? 1, limit: next.next }];
      if (index < length-1) {
        const result = await visit(next, index+1, path, selected);
        if (result) return result;
        continue;
      }
      if (!selected || (!g.row.later && selected.index !== index)) continue;
      const writes = next.pending.filter(c => c.attemptId >= previous.next && c.kind === g.row.operation &&
        (!fixed || c.attemptId === proposal.attempt));
      for (const target of writes) {
        if (stats.replays >= bounds.replays) { gaps.add("replays"); return; }
        stats.replays++;
        try { return await confirm(p, path, selected.index, selected.request, target); }
        catch { gaps.add("unconfirmed prefix"); }
      }
    }
  }
  return visit(undefined,0,[]);
}

export function compareExchange(a,b) {
  if (!same(a.request?.payload, b.request?.payload) || !same(a.answer.payload, b.answer.payload) ||
      a.answer.kind !== b.answer.kind || a.request?.kind !== b.request?.kind) return;
  const alsoChanged = [];
  if (!same(a.request,b.request) || !same(a.answer,b.answer)) alsoChanged.push("exchange metadata");
  if (a.anchor !== b.anchor || !same(a.inputs.slice(1), b.inputs.slice(1))) alsoChanged.push("input schedule");
  if (!same(a.others,b.others)) alsoChanged.push("other requests");
  if (!same(a.inputs[0],b.inputs[0])) alsoChanged.push("start");
  return { alsoChanged };
}

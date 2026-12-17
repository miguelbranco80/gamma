// Confirm both ends in an ordinary generated program with guards and a
// fresh SQLite store. No request, attempt, reply or timer enters through
// a low-level dispatch. No local answer is invented.
import { ContractError } from "../../../runtime/src/index.ts";
import { advance } from "./decision-model.mjs";
import { extendedInputs } from "./exchange-insertions.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { scriptedRun } from "./scripted-run.mjs";

export class ClaimMismatch extends Error {}

export const exchangeValue = (side,k) => k.split(".").slice(1).map(wireKey)
  .reduce((v,n) => v?.[n],side.write.payload);

export function contradictsExchange(p,mode,a,b) {
  const left=a.inputs[0].init, right=b.inputs[0].init;
  return mode==="exchange" || (mode==="sameKey" && same(left[p.key],right[p.key])) ||
    (mode==="sameStart" && same(left,right));
}

// Changing a start or an earlier input can send the machine to a
// different state or cancel work required by this recorded suffix.
export function availableInput(p,prev,e) {
  if (!e) return true;
  if (!Object.hasOwn(p.machine.source.states[prev?.state.tag]?.on ?? {},e.kind)) return false;
  if (e.attemptId && !prev.pending.some(c=>c.attemptId===e.attemptId && c.kind===e.kind.split("::")[0])) return false;
  if (e.timerId && !prev.timers.some(t=>t.name===e.kind && t.due===e.payload.at)) return false;
  return true;
}

// Check the generated command, the adapter's actual request and the
// persistent row. Equal bodies alone could identify the previous try.
function claimed(run, saved, command, status) {
  const row = run.calls.find(x => x.attemptId === command.attemptId);
  const db = saved.get(command.attemptId);
  const matches = x => x?.kind === command.kind && x.claimGen === 1 && x.timeoutMs === command.timeoutMs &&
    x.safeUntilMs === (command.safeUntilMs ?? null) && x.readonly === command.readonly && same(x.payload,command.payload);
  if (row?.instanceId !== "sample" || !matches(row) || db?.status !== status ||
      ![0,1].includes(db.readonly) || !matches({...db,readonly:!!db.readonly,payload:JSON.parse(db.body)}))
    throw new ClaimMismatch("Different saved or dispatched exchange request");
  return row;
}

async function confirm(p, trace, anchor, source, target) {
  return scriptedRun(p, async run => {
    const inputs = [];
    const saved = run.store.db.prepare(`SELECT kind, claim_gen AS claimGen, timeout_ms AS timeoutMs,
      safe_until_ms AS safeUntilMs, readonly, payload_json AS body, status
      FROM outbox WHERE instance_id='sample' AND attempt_id=?`);
    for (const { input, next } of trace) {
      if (inputs.length === trace.length-1 && saved.get(target.attemptId))
        throw new ClaimMismatch("Target attempt already existed before the final handler");
      const { steps, delivered } = await run.step(input);
      const [step] = steps;
      requireThat(steps.length === 1 && !step.deferred && !step.ignored && step.state === next &&
        step.event === (input.event?.kind ?? "init") && step.atMs === input.atMs, "Different committed prefix");
      inputs.push({ atMs: input.atMs, ...delivered });
    }
    const request = source && claimed(run, saved, source, "Settled");
    // Pump a newly queued target through the same command validator and
    // adapter path as the earlier request. This may reject the prefix if
    // an expiry intervenes. The target does not receive a synthetic answer.
    await run.claim([{ kind: target.kind, attemptId: target.attemptId, claimGen: 1 }]);
    const write = claimed(run, saved, target, "Dispatched");
    // A new continuation can replace a whole set of sibling reads.
    // Verify all intervening handoffs, including any subsequently
    // cancelled attempts, against the issued command and durable row.
    const others = run.calls.filter(x => x !== request && x !== write);
    if (trace[0].pending) for (const c of others) {
      const issued = trace.find(t => t.first <= c.attemptId && c.attemptId < t.limit);
      const command = issued?.pending.find(x => x.attemptId === c.attemptId);
      if (!command) throw new ClaimMismatch("Unexpected intervening exchange request");
      const answered = inputs.some(i => i.event?.attemptId === c.attemptId);
      const live = trace.at(-1).pending.some(x => x.attemptId === c.attemptId);
      claimed(run,saved,command,answered ? "Settled" : live ? "Dispatched" : "Cancelled");
    }
    return { inputs, anchor, ...(request && { request }), answer: inputs[anchor].event, write,
      others };
  });
}

export async function replayExchange(p, g, proposal, bounds, stats, gaps) {
  const { steps, anchor, issue, inputs: fixed, extend } = proposal;
  const length = extend ? extend.length + 1 : fixed?.length ?? steps.length;
  if (!length || length > bounds.steps) return;
  async function visit(previous, index, trace, source) {
    const step = steps?.[index];
    if (step && (previous?.state.tag ?? null) !== step.from) return;
    const inputs = extend ? extendedInputs(p,g.row,proposal,index,previous,gaps) :
      fixed ? [fixed[index]] : step.seed ? [{atMs:previous?.now ?? 0,...step.seed}] :
      [...(step.text ?? []).flatMap(fields => inputsFor(p,{...step,fields},previous,gaps)),
        ...inputsFor(p, step, previous, gaps)];
    if (!fixed && !index && proposal.alternatives)
      inputs.push(...inputsFor(p,{ ...step, fields: { now:0 } },previous,gaps));
    if (!inputs.length) gaps.add("no matching input");
    for (const input of inputs) {
      if (stats.decisions >= bounds.decisions || stats.replays >= bounds.replays) {
        gaps.add("execution budget"); return;
      }
      if (!Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
      if (!valid(p,input)) { stats.rejected++; continue; }
      if (fixed && anchor!==undefined && !availableInput(p,previous,input.event)) { stats.rejected++; continue; }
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
      if (((fixed && anchor===undefined) || index===anchor) && input.event?.kind === g.row.event && previous.state.tag === g.row.receivedIn) {
        const request = previous.pending.find(c => c.attemptId === input.event.attemptId);
        if (request?.kind !== g.row.request) continue;
        if (issue !== undefined && (request.attemptId < trace[issue].first || request.attemptId >= trace[issue].limit)) continue;
        selected = { index, request };
      }
      const path = [...trace,{ input, next: next.state.tag, first: previous?.next ?? 1, limit: next.next,
        ...((extend || g.row.insertedInput || proposal.checkAll) && {pending:next.pending}) }];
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
        catch (e) {
          if (e instanceof ClaimMismatch) throw e;
          gaps.add("unconfirmed prefix");
        }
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

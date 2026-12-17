// A model path proposes an event order. Explore typed generated decisions
// under executable guards and require an independent SQLite replay.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { requireThat, same, wireKey } from "./load.mjs";
import { candidates, replyCombinations } from "./compare-probe.mjs";
import { actions, advance, starts } from "./decision-model.mjs";
import { program } from "./upgrade-store.mjs";

const timeout = event => event?.kind.endsWith("::TimedOut");

export function decision(p, frame, input, onViewError, onDecision) {
  const steps = [], queued = [];
  const result = advance(p, frame, input, (before, event, next) => {
    onDecision?.(next);
    const replay = event && event !== input.event;
    // Still deferred items stay in the FIFO. Only newly queued items
    // and actual replays generate a trace entry in the store.
    if (replay && next.deferred) return;
    const phase = !event ? "Init" : replay ? "Replay" : "Step";
    const deferred = !!next.deferred;
    const ignored = event && !deferred && !Object.hasOwn(p.machine.source.states[before].on, event.kind);
    queued.push(next.outboxCmds);
    steps.push({ phase, event: event?.kind ?? "init", state: next.nextState.tag, atMs: input.atMs, deferred, ignored: !!ignored });
  }, onViewError);
  return { frame: result.frame, steps, queued };
}

export function matches(want, step, input) {
  if (!want || want.state !== step.state || want.event !== step.event) return false;
  const action = step.deferred ? "Defer" : !step.ignored ? step.phase :
    step.phase === "Replay" ? "ReplayIgnore" : input.event.timerId ? "IgnoreTimer" : "IgnoreReply";
  if (want.action.split("_")[0] !== action) return false;
  const flags = want.replyInputs ?? (want.replyFlag ? [want.replyFlag] : []);
  const answer = input.event?.payload;
  return flags.every(({ field, value }) => typeof value === "boolean" &&
    (field === "<payload>" ? answer : answer?.[wireKey(field)]) === value);
}

export function replySeeds(want, seeds) {
  if (!want?.replyInputs) return seeds;
  const fields = want.replyInputs.map(r => r.field);
  return replyCombinations(seeds, kind => kind === want.event ? fields : undefined);
}

export async function commitStep(run, { input, steps }, check = requireThat) {
  const { event } = input;
  const result = await run.step(input);
  check(same(steps, result.steps) && run.state().tag === steps.at(-1).state,
    "SQLite committed a different sequence of decisions");
  if (event?.attemptId) {
    const row = run.store.db.prepare("SELECT status, claim_gen, kind FROM outbox WHERE attempt_id=?").get(event.attemptId);
    check(row?.status === "Settled" && row.claim_gen === event.claimGen && row.kind === event.kind.split("::")[0],
      "SQLite did not settle the matching claim");
  }
  if (event?.timerId) {
    const { timerId } = result.delivered.event;
    const row = run.store.db.prepare("SELECT name, due_at_ms, status FROM timers WHERE timer_id=?").get(timerId);
    check(row?.status === "Fired" && row.name === event.kind && row.due_at_ms === event.payload.at,
      "SQLite did not retire the matching timer");
  }
  result.steps[0].input = result.delivered;
  return result.delivered;
}

export async function guidedReplay(compiler, file, p, model, result, gaps, options) {
  const { bounds, confirm } = options;
  requireThat(!p.machine.local, "A bound local peer is needed for SQLite replay.");
  requireThat(!model.some(s => s.action === "ClockAdvancePastSafe"), "The model crosses an abstract clock cutoff.");
  requireThat(!model.some(s => s.event?.endsWith("::UncertainCrash")), "This trace needs crash recovery.");
  const { explored } = result;
  const seen = new Set(), pair = [p];
  let fresh;
  async function visit(frame, index, path) {
    const seeds = options.inputs ? options.inputs(frame,index) :
      frame ? actions(pair, [frame], bounds, gaps) : starts(pair, bounds);
    const inputs = options.inputs ? seeds : replySeeds(model[index], seeds);
    for (const { input, execute } of candidates(pair, inputs, bounds.probes)) {
      if (explored.tried >= bounds.limit || explored.sqlite >= bounds.runs) {
        gaps.add(explored.tried >= bounds.limit ? "limit" : "runs");
        return;
      }
      explored.tried++;
      if ((input.event?.kind ?? "init") !== model[index].event) continue;
      const position = model[index].batchPosition;
      if (position!==undefined && (!input.event?.attemptId || frame?.pending[position-1]?.attemptId!==input.event.attemptId)) continue;
      if (timeout(input.event) && input.atMs === frame.now) continue;
      let step;
      try { step = execute(() => decision(p, frame, input)); }
      catch (e) {
        if (!(e instanceof ArithmeticError || e instanceof ContractError || e instanceof ProtocolError || e instanceof RefinementError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (!step.frame) continue;
      const miss = step.steps.findIndex((s, i) => {
        const row = model[index + i];
        // A transaction can replay queued events after the target send.
        if (!row && options.allowReplayTail && s.phase === "Replay") return false;
        return !matches(row, s, input) || (options.check && !options.check(row, step.queued[i]));
      });
      if (miss >= 0) {
        const actual = step.steps[miss], expected = model[index + miss];
        if (expected && actual.state !== expected.state && index + miss > (result.sample?.index ?? -1)) {
          result.sample = { index: index + miss, event: actual.event, atMs: actual.atMs, reached: actual.state, expected: expected.state };
        }
        continue;
      }
      const next = index + step.steps.length;
      explored.matchedSteps = Math.max(explored.matchedSteps, next);
      const prefix = [...path, { input, steps: step.steps, queued: step.queued }];
      if (p.machine.terminalTags.has(step.frame.state.tag) && (next < model.length || options.unfinished)) {
        gaps.add("terminal state");
        continue;
      }
      if (next < model.length) {
        const key = JSON.stringify([next, step.frame]);
        if (seen.has(key)) continue;
        seen.add(key);
        const found = await visit(step.frame, next, prefix);
        if (found) return found;
        continue;
      }
      if (options.unfinished && (step.frame.pending.length || step.frame.timers.length || step.frame.waiting)) {
        gaps.add("remaining work");
        continue;
      }
      if (options.attempted) {
        const script = prefix.map(s=>s.input);
        if (options.attempted.some(inputs=>same(inputs,script))) continue;
        options.attempted.push(script);
      }
      fresh ??= await program(compiler, file, p);
      explored.sqlite++;
      try { return await confirm(fresh, prefix); }
      catch (e) { result.reason ??= e.message; }
    }
  }
  return visit(undefined, 0, []);
}

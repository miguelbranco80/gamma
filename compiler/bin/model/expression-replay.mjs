// A solver assignment alone never fails a review. Require an admitted
// start and the same failure in generated decisions and a fresh SQLite
// runner, with executable guards enabled in both. Do not inject replies.
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { advance } from "./decision-model.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat, same } from "./load.mjs";
import { fault, inputsFor, inputValues, valid } from "./source-inputs.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, values: inputValues, decisions: 256, replays: 8,
  startMs: "symbolic", preferSmallStart: true, maxClockMs: Number.MAX_SAFE_INTEGER };
const kindOf = e => ({ name: e.name, message: e.message });

async function confirm(p, path, expected) {
  let failure;
  try {
    await scriptedRun(p, async run => {
      for (const [i, { input, next }] of path.entries()) {
        requireThat(valid(p, input), "Rejected inbound value");
        let result;
        try { result = await run.step(input); }
        catch (e) {
          if (i === path.length - 1 && fault(e) && run.trace.length === i && same(expected,kindOf(e))) {
            failure = { ...expected, step: i, event: input.event?.kind ?? "init", atMs: input.atMs,
              from: run.trace.at(-1)?.state ?? null };
          }
          throw e;
        }
        const [step] = result.steps;
        requireThat(result.steps.length === 1 && !step.deferred && !step.ignored &&
          step.state === next && step.event === (input.event?.kind ?? "init") && step.atMs === input.atMs,
          "Different committed prefix");
      }
    }, { startMs: path[0].input.atMs });
  } catch (e) {
    // An error in cleanup or a rejected prefix cannot attest this step.
    if (failure && same(expected, kindOf(e))) return failure;
  }
}

// Bounded depth-first search fills holes and chooses a live attempt.
// A solver-selected path need not be the one the runner actually takes.
async function replay(p, proposal, result, gaps) {
  const { steps, target, digest } = proposal;
  const stats = result.explored;
  async function visit(previous, index, trace) {
    const step = steps[index];
    if ((previous?.state.tag ?? null) !== step.from) return;
    const inputs = inputsFor(p, step, previous, gaps);
    if (!inputs.length) gaps.add("no matching input");
    for (const input of inputs) {
      if (stats.decisions >= bounds.decisions || stats.replays >= bounds.replays) {
        gaps.add("execution budget"); return;
      }
      const start = trace[0]?.input.atMs ?? input.atMs;
      if (!Number.isSafeInteger(input.atMs) || input.atMs < start || start < 0 ||
          input.atMs - start > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
      if (!valid(p, input)) { stats.rejected++; continue; }
      let next;
      stats.decisions++;
      try { next = advance(p, previous, input).frame; }
      catch (e) {
        if (e instanceof ContractError) { stats.guarded++; continue; }
        if (!fault(e)) throw e;
        if (index !== steps.length - 1) { gaps.add("earlier failure"); continue; }
        stats.replays++;
        const path = [...trace, { input }];
        const observed = await confirm(p, path, kindOf(e));
        if (observed) return { ...observed, target, queryDigest: digest, replayed: true, trace: path.map(s => s.input) };
        gaps.add("unconfirmed"); continue;
      }
      if (next && index + 1 < steps.length && next.state.tag === step.to) {
        const problem = await visit(next, index + 1, [...trace, { input, next: step.to }]);
        if (problem) return problem;
      }
    }
  }
  return visit(undefined, 0, []);
}

export async function expressionReplay(compiler, file, proof) {
  const open = proof?.evaluation?.sites?.filter(s => s.status === "open");
  if (!open?.length || proof.status !== "proved") return;
  const gaps = new Set();
  const result = { status: "unverified", bounds, open: open.length,
    explored: { paths: 0, satisfiable: 0, assignments: 0, decisions: 0, rejected: 0, guarded: 0, replays: 0 },
    scope: "Fresh SQLite runner with guards. Nonnegative simulated start, preferring zero or one millisecond. Replies are hypothetical. No real recipients, services or upgrades.",
    limits: "The target is a search hint. The observed error may be another expression on the same step. No failure in this search does not prove safety." };
  try {
    const plan = inductionPlan(compiler, file, proof.digest);
    const goals = open.map(target => {
      const h = plan.handlers[target.handler], site = h.sites[target.index];
      requireThat(site.safe && target.label === site.label && target.line === site.line, "Inconsistent expression site");
      return { h, goal: "(and " + site.when + " (not " + site.safe + "))", target };
    });
    let p;
    for (const proposal of proposals(plan, goals, result, gaps, bounds)) {
      if (!p) {
        p = await enforcedProgram(compiler, file, await program(compiler,file));
        requireThat(p.info.digest === plan.digest, "Build changed since expression analysis");
        requireThat(!p.machine.local, "A local worker needs a paired run");
        result.program = p.info;
      }
      const confirmed = await replay(p, proposal, result, gaps);
      if (confirmed) { result.firstFailure = confirmed; break; }
      const x = result.explored;
      if (x.decisions >= bounds.decisions || x.replays >= bounds.replays) break;
    }
    result.status = result.firstFailure ? "failed" : result.explored.decisions ? "sampled" : "no-replay";
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result, gaps: [...gaps] };
}

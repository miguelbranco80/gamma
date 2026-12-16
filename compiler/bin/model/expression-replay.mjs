// A solver assignment alone never fails a review. Require an admitted
// start and the same failure in generated decisions and a fresh SQLite
// runner, with executable guards enabled in both. Do not inject replies.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { advance } from "./decision-model.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { examples, distinct } from "./sample-values.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, values: 4, decisions: 256, replays: 8 };
const fault = e => e instanceof ArithmeticError || e instanceof RefinementError || e instanceof ProtocolError;
const kindOf = e => ({ name: e.name, message: e.message });
const noKey = (p, k) => !Object.hasOwn(p ?? {}, k);

// Use Gamma spellings for reasoning and the generated wire schema for
// execution. Fill only unmodeled fields (e.g. optional data) from examples.
function substitute(seed, fields, roles) {
  let value = seed;
  for (const [name, v] of Object.entries(fields)) {
    const [role, ...path] = name.split(".");
    if (!roles.includes(role)) continue;
    function replace(obj, at) {
      if (at === path.length) return v;
      const key = wireKey(path[at]);
      return { ...obj, [key]: replace(noKey(obj,key) ? undefined : obj[key], at + 1) };
    }
    value = replace(value, 0);
  }
  return value;
}

function inputsFor(p, step, previous, gaps) {
  const { fields, event: kind } = step;
  const { inputs } = p.machine;
  const now = Math.max(previous?.now ?? 0, fields.now);
  const samples = (shape, roles, refs) => {
    let seeds = [];
    try { seeds = examples(p, shape, bounds.values, refs); }
    catch { gaps.add("no extra samples"); }
    return distinct([undefined, ...seeds].map(seed => substitute(seed, fields, roles)));
  };
  if (!kind) {
    const key = p.key ? { [p.key]: JSON.stringify(["scope","request-1"]) } : {};
    return samples(["record", p.layout.args], ["start","init"], [])
      .map(init => ({ init: { ...init, ...key }, atMs: 0 }));
  }
  if (inputs.timers.has(kind)) {
    return previous.timers.flatMap(({ name, due }, i) => name === kind ?
      [{ atMs: Math.max(due, previous.now), event: { kind, timerId: i + 1, payload: { at: due } } }] : []);
  }
  const payload = (event, value) => value === undefined ? event : { ...event, payload: value };
  if (inputs.events.has(kind)) {
    return samples(p.layout.events[kind], ["input"], [previous.context])
      .map(value => ({ atMs: now, event: payload({ kind }, value) }));
  }
  if (!inputs.replies.has(kind)) return [];
  const [op, tag] = kind.split("::");
  if (tag === "UncertainCrash") { gaps.add("crash"); return []; }
  return previous.pending.flatMap(cmd => {
    if (cmd.kind !== op) return [];
    const event = { kind, attemptId: cmd.attemptId, claimGen: 1 };
    if (tag === "Expired") {
      if (!Number.isSafeInteger(cmd.safeUntilMs)) return [];
      const at = Math.max(previous.now, cmd.safeUntilMs);
      return [{ atMs: at, event: payload(event, { at }) }];
    }
    const atMs = tag === "TimedOut" ? previous.now + cmd.timeoutMs : now;
    return samples(p.layout.operations[op].replies[tag], ["input"], [cmd.payload, previous.context])
      .map(value => ({ atMs, event: payload(event, value) }));
  });
}

function valid(p, input) {
  try {
    const { protocol } = p.machine;
    if (input.init) {
      protocol.arguments(input.init);
      protocol.context(p.machine.extractContext(input.init));
    } else protocol.event(input.event);
    return true;
  } catch (e) {
    if (fault(e)) return false;
    throw e;
  }
}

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
    });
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
      if (!Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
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
    scope: "Fresh SQLite runner with guards. Clock starts at zero. Replies are hypothetical. No real recipients, services or upgrades.",
    limits: "The target is a search hint. The observed error may be another expression on the same step. No failure in this search does not prove safety." };
  try {
    const plan = inductionPlan(compiler, file, proof.digest);
    const goals = open.map(target => {
      const h = plan.handlers[target.handler], site = h.sites[target.index];
      requireThat(site.safe && target.label === site.label && target.line === site.line, "Inconsistent expression site");
      return { h, goal: "(and " + site.when + " (not " + site.safe + "))", target };
    });
    let p;
    for (const proposal of proposals(plan, goals, result, gaps)) {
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

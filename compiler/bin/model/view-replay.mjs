// Ask for a successful decision followed by a failing view, using the
// standalone snapshot check as a search hint only. A read does not run
// inside the decision and cannot roll back an already committed step.
import { ContractError, sameValue as same } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { priorChecks } from "./guarded-expressions.mjs";
import { and } from "./induction-logic.mjs";
import { requireThat } from "./load.mjs";
import { checkCommands } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, inputValues, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { viewSafety,viewSites,guardedViews } from "./view-safety.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, values: inputValues, decisions: 256, replays: 8,
  startMs: "symbolic", preferSmallStart: true, maxClockMs: Number.MAX_SAFE_INTEGER };

function goals(sites, gaps) {
  const goals = [];
  for (const {target,read,site,tag,routes} of sites) {
    for (const { h, r } of routes) {
      if (goals.length === bounds.goals) { gaps.add("goals"); return goals; }
      const tests = [r.when, read.domain, read.committed ?? "true", site.when, "(not " + site.safe + ")"];
      // A direct match on a named sum gives the snapshot arm just the
      // selected payload. Untranslated projections remain unconstrained.
      if (tag) {
        const selected = r.updates["saved.#is_" + tag];
        if (selected) tests.push(selected);
        else gaps.add("unlinked tag");
      }
      for (const [field, x] of Object.entries(read.vars)) {
        const key = tag ? field.replace(/^saved/, "saved.#as_" + tag) : field;
        const written = r.updates[key];
        if (written !== undefined) tests.push("(= " + x + " " + written + ")");
        else gaps.add("unlinked field");
      }
      goals.push({ h, r: { ...r, when: and(tests) }, target });
    }
  }
  return goals;
}

function readError(view, state) {
  try { view(state); }
  catch (e) {
    if (!fault(e)) throw e;
    return { name: e.name, message: e.message };
  }
}

// A guard can throw while checking a helper argument or doing arithmetic.
// Observe the failing predicate itself. The same exception from the
// handler or a command validator must remain a decision failure.
// Only the synchronous discovery call sees these wrappers.
function probeDecision(p, previous, input) {
  const rules = p.layout.rules ?? [];
  const tests = rules.map(rule => rule.test);
  let guardError;
  try {
    for (const [i, rule] of rules.entries()) {
      rule.test = function (...args) {
        try { return tests[i].apply(this, args); }
        catch (e) { guardError = e; throw e; }
      };
    }
    return decision({ ...p, views: {} }, previous, input);
  } catch (e) {
    if (e instanceof ContractError || (e === guardError && fault(e))) return null;
    throw e;
  } finally {
    for (const [i, rule] of rules.entries()) rule.test = tests[i];
  }
}

async function confirm(p, path, view, expected) {
  return scriptedRun(p, async run => {
    const trace = [], issued = [];
    for (const step of path) {
      trace.push({ atMs: step.input.atMs, ...await commitStep(run, step) });
      checkCommands(run, issued, step);
      requireThat(same(run.state(), step.frame.state) && same(run.store.getContext("sample"), step.frame.context),
        "SQLite committed a different state or context");
    }
    const state = run.state();
    requireThat(run.store.db.isTransaction === false, "Read before commit");
    const error = readError(p.views[view], state);
    requireThat(same(error, expected) && same(run.state(), state), "Different read after commit");
    return { ...error, view, state, terminal: p.machine.terminalTags.has(state.tag), trace };
  }, { startMs: path[0].input.atMs });
}

async function exercise(compiler, file, plan, targets, result, gaps, initial) {
  let p, fresh;
  const stats = result.explored;
  const full = () => stats.decisions >= bounds.decisions || stats.replays >= bounds.replays;
  async function visit({ steps, target, digest }, previous, path) {
    const step = steps[path.length];
    if ((previous?.state.tag ?? null) !== step.from) return;
    const inputs = inputsFor(p, step, previous, gaps);
    if (!inputs.length) gaps.add("no matching input");
    for (const input of inputs) {
      if (full()) return;
      const start = path[0]?.input.atMs ?? input.atMs;
      if (!Number.isSafeInteger(input.atMs) || input.atMs < start || start < 0 ||
          input.atMs - start > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
      if (!valid(p, input)) { stats.rejected++; continue; }
      let next;
      stats.decisions++;
      // Evaluate only the requested view, after a successful transition.
      try { next = probeDecision(p, previous, input); }
      catch (e) {
        if (fault(e)) { gaps.add("decision failed"); continue; }
        throw e;
      }
      if (next === null) { stats.guarded++; continue; }
      if (next.frame?.state.tag !== step.to || next.steps.length !== 1 ||
          next.steps[0].ignored || next.steps[0].deferred) continue;
      const prefix = [...path, { input, ...next }];
      if (prefix.length < steps.length) {
        const found = await visit({ steps, target, digest }, next.frame, prefix);
        if (found) return found;
        continue;
      }
      const view = target.event.slice("view ".length), tag = target.from.split(".")[1];
      if (tag && next.frame.state.value?.tag !== tag) continue;
      stats.reads++;
      const error = readError(p.views[view], next.frame.state);
      if (!error) continue;
      fresh ??= await program(compiler, file, p);
      stats.replays++;
      try {
        const observed = await confirm(fresh, prefix, view, error);
        return { ...observed, target, queryDigest: digest, replayed: true };
      } catch (e) { gaps.add(e.message.slice(0,128)); }
    }
  }
  const search = { ...plan, smt: plan.smt + plan.snapshots.smt,
    strings: initial?.strings ?? [...new Set([...plan.strings,...plan.snapshots.strings])],
    startConditions: initial?.header };
  for (const proposal of proposals(search, targets, result, gaps, bounds)) {
    if (!p) {
      p = await enforcedProgram(compiler, file);
      requireThat(p.info.digest === plan.digest, "Build changed since view analysis");
      requireThat(!p.machine.local, "A local worker needs a paired run");
      result.program = p.info;
    }
    const failure = await visit(proposal, undefined, []);
    if (failure) { result.firstFailure = failure; return; }
    if (full()) { gaps.add("execution budget"); return; }
  }
}

const statistics = () => ({ paths:0, satisfiable:0, assignments:0, decisions:0, rejected:0, guarded:0, reads:0, replays:0 });

export async function viewReplay(compiler, file, proof, out) {
  const open = proof?.snapshotEvaluation?.sites?.filter(s => s.status === "open" && /^view v\d+$/.test(s.event));
  if (!open?.length || proof.status !== "proved") return;
  const gaps = new Set();
  const result = { status: "unverified", bounds, open: open.length,
    explored: statistics(),
    scope: "Generated views on fresh SQLite snapshots with executable guards. Simulated clock and replies. No upgrades or real services.",
    limits: "The target guides input selection. Another calculation in the same view can fail. No failure in this search does not prove safety." };
  try {
    const plan = inductionPlan(compiler, file, proof.digest);
    const sites = viewSites(plan,open);
    // Certify against *all* incoming routes, including those outside
    // the replay budget. Still try to reproduce a failure independently.
    result.safety = viewSafety(plan,sites,out);
    await exercise(compiler, file, plan, goals(sites,gaps), result, gaps);
    if (!result.firstFailure && result.safety.checks.some(c=>c.reason==="A possible write remains")) {
      try {
        const prior = await priorChecks(compiler,file,plan,await enforcedProgram(compiler,file),gaps);
        if (prior) {
          const admitted=guardedViews(result.safety,plan,sites,out,prior);
          // Keep the original independent probes. A solver can choose
          // the same value for two inputs even when the guard refuses it.
          const unresolved = admitted.filter((s,i)=>result.safety.checks[i]?.status!=="proved");
          if (unresolved.length && result.explored.guarded) {
            const retry = {explored:statistics()};
            if (prior.replies) result.withReplyGuards=retry.explored;
            else result.withStartGuards=retry.explored;
            await exercise(compiler,file,prior.plan,goals(unresolved,gaps),retry,gaps,prior.start);
            if (retry.firstFailure) result.firstFailure=retry.firstFailure;
          }
        }
      } catch(e) { gaps.add(e.message.slice(0,140)); }
    }
    if (result.firstFailure) {
      const {target} = result.firstFailure;
      for (const check of result.safety.checks) if (check.target===target && check.status==="proved")
        check.status="disagreement";
    }
    result.status = result.firstFailure ? "failed" :
      result.explored.reads || result.withStartGuards?.reads || result.withReplyGuards?.reads ? "sampled" : "no-replay";
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result, gaps: [...gaps] };
}

export function viewFailureLines(report) {
  const f = report?.firstFailure;
  if (!f || report.status !== "failed") return [];
  return ["SQLite committed " + f.state.tag + ". Reading view " + f.view + " failed with " + f.message + ".",
    ...f.trace.map(({ init, event, atMs }) => {
      const value = init ?? event.payload;
      return atMs + " ms · " + (event?.kind ?? "start") + (value === undefined ? "" : " " + JSON.stringify(value));
    }), "Search started at line " + f.target.line + ". Guards enabled, simulated clock and replies."];
}

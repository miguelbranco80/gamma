// A solver assignment alone never fails a review. Require an admitted
// start and the same failure in generated decisions and a fresh SQLite
// runner, with executable guards enabled in both. Do not inject replies.
import { ContractError } from "../../../runtime/src/index.ts";
import { guardedExpressions,priorChecks } from "./guarded-expressions.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { advance } from "./decision-model.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat, same } from "./load.mjs";
import { fault, inputsFor, inputValues, valid } from "./source-inputs.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { planSplits } from "./text-splits.mjs";
import { followDeadlines } from "./forced-timer.mjs";

const bounds = { ...prefixLimits, values: inputValues, decisions: 256, replays: 8,
  startMs: "symbolic", preferSmallStart: true, maxClockMs: Number.MAX_SAFE_INTEGER };
const kindOf = e => ({ name: e.name, message: e.message });

async function confirm(p, path, expected) {
  let failure;
  const trace=[];
  try {
    await scriptedRun(p, async run => {
      for (const [i, { input, next }] of path.entries()) {
        requireThat(valid(p, input), "Rejected inbound value");
        // The model numbers *active* timers. The store uses durable ids,
        // which can be different after a repeated entry.
        const event=input.event;
        const delivered=event?.timerId ? {...input,event:{...event,timerId:run.due(input)}} : input;
        trace.push(delivered);
        let result;
        try { result = await run.step(delivered); }
        catch (e) {
          if (i === path.length - 1 && fault(e) && run.trace.length === i && same(expected,kindOf(e))) {
            const calls=run.calls.map(({kind,attemptId,claimGen,atMs})=>({kind,attemptId,claimGen,atMs}));
            if (event?.attemptId && !event.kind.endsWith("::Expired") &&
                !calls.some(c=>c.attemptId===event.attemptId && c.claimGen===event.claimGen &&
                  c.kind===event.kind.split("::")[0])) throw e;
            failure = { ...expected, step: i, event: input.event?.kind ?? "init", atMs: input.atMs,
              from: run.trace.at(-1)?.state ?? null,trace,...calls.length?{calls}:{} };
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
async function replay(p, proposal, result, gaps, words) {
  const { steps, target, digest } = proposal;
  const stats = result.explored;
  async function visit(previous, index, trace) {
    const step = steps[index];
    if ((previous?.state.tag ?? null) !== step.from) return;
    const inputs = inputsFor(p, step, previous, gaps);
    if (!inputs.length) gaps.add("no matching input");
    for (const input of words ? words.enrich(inputs) : inputs) {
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
        if (observed) return { ...observed, target, queryDigest: digest, replayed: true };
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

const statistics=()=>({ paths:0,satisfiable:0,assignments:0,decisions:0,rejected:0,guarded:0,replays:0 });

// The extra formulas only guide the search. Require the ordinary generated
// decision and the SQLite runner to fail at the same step on the same input.
export async function replayGoals(compiler,file,plan,targets,restrict) {
  const gaps=new Set(),result={status:"no-replay",open:targets.length,bounds,explored:statistics(),
    scope:"Fresh SQLite with guards. Hypothetical replies on live attempts. The target is a search hint. An earlier calculation on this step can also fail."};
  try {
    let p;
    for (const proposal of proposals(plan,targets,result,gaps,bounds,restrict)) {
      if (!p) {
        p=await enforcedProgram(compiler,file,await enforcedProgram(compiler,file));
        requireThat(p.info.digest===plan.digest,"Build changed before rule replay");
        requireThat(!p.machine.local,"A local worker needs a paired run");
        result.program=p.info;
      }
      const failure=await replay(p,proposal,result,gaps);
      if (failure) {
        result.firstFailure=failure;
        result.status="failed";
        break;
      }
      if (result.explored.decisions) result.status="sampled";
      if (result.explored.decisions>=bounds.decisions || result.explored.replays>=bounds.replays) break;
    }
  } catch(e) {result.error=e.message.slice(0,160);}
  return {...result,gaps:[...gaps]};
}

function goals(plan,open) {
  return open.map(target=>{
    const h=plan.handlers[target.handler],site=h.sites[target.index];
    requireThat(site.safe && target.label===site.label && target.line===site.line,"Inconsistent expression site");
    return {h,goal:"(and "+site.when+" (not "+site.safe+"))",target};
  });
}

export async function expressionReplay(compiler, file, proof, out) {
  const open = proof?.evaluation?.sites?.filter(s => s.status === "open");
  if (!open?.length || proof.status !== "proved") return;
  const gaps = new Set();
  const result = { status: "unverified", bounds, open: open.length,
    explored: statistics(),
    scope: "Fresh SQLite runner with guards. Nonnegative simulated start, preferring zero or one millisecond. Replies are hypothetical. No real recipients, services or upgrades.",
    limits: "The target is a search hint. The observed error may be another expression on the same step. No failure in this search does not prove safety." };
  try {
    const plan = inductionPlan(compiler, file, proof.digest);
    let p,probe,words;
    async function load() {
      if (!p) {
        probe=await enforcedProgram(compiler,file);
        p=await enforcedProgram(compiler,file,probe);
        requireThat(p.info.digest===plan.digest,"Build changed since expression analysis");
        requireThat(!p.machine.local,"A local worker needs a paired run");
        result.program=p.info;
      }
      return p;
    }
    async function exercise(source,targets,run) {
      for (const proposal of proposals(source,goals(source,targets),run,gaps,bounds)) {
        await load();
        let confirmed=await replay(p,proposal,run,gaps);
        // The scalar model can choose the failing arithmetic without
        // spelling the text needed to reach it. Keep the original search
        // and retry its paths with real slices of compared literals.
        if (!confirmed && plan.joins?.length) {
          if (!words) {
            words=planSplits(plan,p) ?? {};
            if (words.stats) {
              result.withText={...words.stats,explored:{paths:0,decisions:0,rejected:0,guarded:0,replays:0}};
              if (words.stats.limited) gaps.add("text split budget");
            }
          }
          if (words.enrich) {
            result.withText.explored.paths++;
            confirmed=await replay(p,proposal,result.withText,gaps,words);
          }
        }
        if (confirmed) {result.firstFailure=confirmed;break;}
        const x=run.explored;
        if (x.decisions>=bounds.decisions || x.replays>=bounds.replays) break;
      }
    }
    await exercise(plan,open,result);
    if (!result.firstFailure) await followDeadlines(plan,open,load,confirm,result,gaps);
    // The first search remains independent. Keep a refusal as evidence
    // and make a new attempt with necessary earlier checks in the query.
    if (!result.firstFailure && p?.info.enforcements && open.some(s=>s.from!==null)) {
      try {
        const prior=await priorChecks(compiler,file,plan,probe,gaps);
        if (prior) {
          result.afterAdmission=guardedExpressions(prior,open,out);
          if (result.explored.guarded || result.withText?.explored.guarded) {
            const search={...prior.plan,strings:prior.start?.strings??prior.plan.strings,
              startConditions:prior.start?.header};
            const retry={explored:statistics()};
            result.withGuards=retry.explored;
            await exercise(search,open.filter(s=>s.from!==null),retry);
            if (result.firstFailure) {
              for (const row of result.afterAdmission.checks)
                if (row.target===result.firstFailure.target && row.status==="proved") row.status="disagreement";
            }
          }
        }
      } catch (e) {gaps.add(e.message.slice(0,160));}
    }
    result.status=result.firstFailure?"failed":result.explored.decisions || result.deadlines?.decisions || result.withText?.explored.decisions || result.withGuards?.decisions?"sampled":"no-replay";
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result, gaps: [...gaps] };
}

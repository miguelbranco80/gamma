// Spend a small input budget on a lost request bound. The model supplies
// an event order and issue counts. SQLite decides whether any chosen
// inputs actually take a candidate past the old number.
import { enforcedProgram } from "./compare-rules.mjs";
import { guidedReplay } from "./guided-replay.mjs";
import { confirmBound } from "./bound-replay-store.mjs";
import { requireThat, same } from "./load.mjs";

const bounds = {
  operations: 4, steps: 48, limit: 2048, runs: 8, arguments: 10, payloads: 8, probes: 2, replay: 4,
  elapsedMs: 30 * 86400000,
};
const natural = x => Number.isSafeInteger(x) && x >= 0;
const lost = (before, after) => natural(before) && (!natural(after) || after > before);
const bound = (proof, name) => proof?.status === "proved"
  ? proof.requests.find(r => r.operation === name)?.upperBound : undefined;

function targets(e) {
  const old = e.previous?.automatic;
  if (!old || !e.current?.automatic) return [];
  const changes = [];
  for (const row of e.current.automatic.requests) {
    const { operation, kind, maxSends } = row;
    const model = old.requests.find(r => r.operation === operation)?.maxSends;
    const source = bound(e.previousInduction, operation);
    const now = bound(e.currentInduction, operation);
    if (!lost(model, maxSends) && !(lost(source, now) && lost(source, maxSends))) continue;
    const direct = natural(source) && (!natural(model) || source <= model);
    const target = { operation, kind, previousLimit: direct ? source : model,
      basis: direct ? "source" : "model", modeledLimit: maxSends };
    changes.push({ row, target, now, coverage: e.current.inputCoverage });
  }
  return changes.sort((a, b) => Number(b.row.kind === "write") - Number(a.row.kind === "write"));
}

function prefix(row, limit, coverage) {
  const { trace, cycleStart: loop } = row.witness ?? {};
  const roots = coverage?.initialStates ?? 1, paths = coverage?.initialPaths ?? 1;
  const first = trace?.[0]?.action;
  const label = /^(InitialCase|Init)_(0|[1-9]\d*)$/.exec(first);
  const valid = roots === 1 ? first === "Init" :
    label && natural(roots) && roots > 1 && natural(paths) && paths >= roots &&
    (label[1] === "InitialCase" ? Number(label[2]) < paths :
      paths > roots && natural(coverage.states) && Number(label[2]) < coverage.states);
  requireThat(valid && trace[0].event === "Init" && !trace.slice(1).some(s => /^(?:InitialCase|Init)(?:_|$)/.test(s.action)),
    "Missing initial model step");
  const counts = row.issueCounts;
  requireThat(counts && Object.values(counts).every(n => natural(n) && n > 0) &&
    same(Object.keys(counts).sort(), row.issueActions.toSorted()), "Missing or invalid issue counts");
  const weight = s => Object.hasOwn(counts, s.action) ? counts[s.action] : 0;
  if (row.maxSends === null) {
    requireThat(natural(loop) && loop < trace.length - 1 && trace[loop].state === trace.at(-1).state &&
      trace.slice(loop + 1).some(weight), "Invalid request cycle");
  } else {
    requireThat(loop === null && natural(row.maxSends) && row.maxSends === trace.reduce((n, s) => n + weight(s), 0),
      "Model path disagrees with its maximum");
  }
  const model = [];
  let n = 0;
  for (let i = 0; n <= limit; i++) {
    if (i === trace.length && loop !== null) i = loop + 1;
    requireThat(i < trace.length && model.length < bounds.steps, "Required model prefix exceeds replay bounds");
    const step = trace[i], count = weight(step);
    // Charge the exact startup label before normalizing to the Init
    // phase. A merged model snapshot cannot identify an input branch.
    model.push(i === 0 ? { ...step, action: "Init", event: "init", count } : { ...step, count });
    n += count;
  }
  return model;
}

async function trial(compiler, file, previous, current, { row, target, now, coverage }) {
  const { operation, previousLimit } = target;
  const gaps = new Set();
  const result = { ...target, status: "unreplayed", explored: { tried: 0, sqlite: 0, matchedSteps: 0 } };
  try {
    const model = prefix(row, previousLimit, coverage);
    result.modelSteps = model.length;
    const run = await guidedReplay(compiler, file, current, model, result, gaps, {
      bounds, allowReplayTail: true,
      check(step, commands) {
        const match = step.count === commands.filter(c => c.kind === operation).length;
        if (!match) gaps.add("different request count");
        return match;
      },
      confirm: (fresh, path) => confirmBound(previous, fresh, path, target),
    });
    if (run) {
      delete result.sample;
      delete result.reason;
      Object.assign(result, run);
      if (run.previous.count > previousLimit || (natural(now) && run.count > now) ||
          (natural(row.maxSends) && run.count > row.maxSends)) {
        result.status = "disagreement";
        result.reason = "A SQLite queue exceeds a reported bound on that same build";
      }
    } else result.reason ??= "No sampled script reproduced the proposed request count";
  } catch (e) { result.reason = e.message; }
  return { ...result, gaps: [...gaps] };
}

function checkProgram(e, side, p) {
  const proof = e[side + "Induction"], execution = e[side + "Executions"];
  if (proof?.status === "proved") requireThat(proof.digest === p.info.digest, "Program changed since source induction");
  if (execution?.program?.digest) requireThat(execution.program.digest === p.info.digest, "Program changed since execution sampling");
}

export async function boundReplay(compiler, files, evidence) {
  const result = {
    status: "unverified", trials: [], bounds, gaps: [],
    scope: "All outbox rows for one operation on a fresh SQLite instance. Executable guards retained. A shared difference compares two ordinary builds.",
    limits: [
      "Counts include settled and cancelled requests. Dispatch, receipt and committed recipient effects are separate.",
      "Model paths suggest inputs. Repeating a cycle a few times cannot show it continues forever. A missing replay is inconclusive.",
      "Simulated time and hypothetical answers. No real provider, crash or local peer. Different private states alone do not count as a release difference.",
    ],
  };
  try {
    const plans = targets(evidence);
    if (!plans.length) return;
    requireThat(files.length === 2, "Expected a pair of releases");
    requireThat(!evidence.previous.assumptions?.length && !evidence.current.assumptions?.length,
      "Model assumptions need a separate replay");
    const before = await enforcedProgram(compiler, files[0]);
    const current = await enforcedProgram(compiler, files[1]);
    checkProgram(evidence, "previous", before);
    checkProgram(evidence, "current", current);
    requireThat(!before.machine.local && !current.machine.local, "Bound local peers need a separate replay");
    requireThat(before.machine.name === current.machine.name && before.key === current.key &&
      same(Object.keys(before.views).sort(), Object.keys(current.views).sort()), "Different public interfaces");
    const previous = await enforcedProgram(compiler, files[0], before);
    result.programs = [previous.info, current.info];
    if (plans.length > bounds.operations) result.gaps.push((plans.length - bounds.operations) + " operations beyond limit");
    for (const plan of plans.slice(0, bounds.operations)) {
      result.trials.push(await trial(compiler, files[1], previous, current, plan));
    }
    result.explored = {
      operations: result.trials.length, tried: result.trials.reduce((n, r) => n + r.explored.tried, 0),
      candidateRuns: result.trials.reduce((n, r) => n + r.explored.sqlite, 0),
    };
    result.status = result.trials.some(t => t.status === "disagreement") ? "disagreement" : "sampled";
  } catch (e) { result.error = e.message; }
  return result;
}

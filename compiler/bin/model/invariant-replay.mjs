// A violation is a finite counterexample to the original state predicate.
// Ask the witness driver for its negation, then evaluate the original
// predicate again on the committed observations. Never change TLC's verdict.
import { requireThat, same } from "./load.mjs";
import { evaluate, modelStep } from "./witness-condition.mjs";
import { search } from "./witness-search.mjs";
import { conflict } from "./witness-store.mjs";

const observed = status => status === "replayed" || status === "other-execution";

export async function violation(compiler, file, program, claim) {
  const { term } = claim;
  const row = await search(compiler, file, program, ["not", term], claim);
  row.term = term;
  if (observed(row.status)) {
    row.proof = evaluate(term, row.observed);
    requireThat(row.proof.holds === false && row.proof.atoms.length,
      "The committed endpoint did not violate the invariant");
  } else if (row.status === "unreplayed") {
    row.reason = "No committed violation in the bounded search";
  }
  return row;
}

// The committed route can have intermediate states outside both the
// violating endpoints and the path chosen by TLC.
export function violationConflict(actual, source) {
  return conflict(actual, source) || conflict(actual, { excludedStates:source?.proofExclusions }) ||
    (source?.status === "all-excluded" && (actual.result || actual.state));
}

export function violationSummary(row, source) {
  if (row.status === "disagreement") return "SQLite reached " + row.conflict + " despite a source exclusion.";
  if (row.status === "unavailable") return "SQLite replay unavailable. The model violation remains unconfirmed.";
  if (source?.status === "all-excluded") {
    const names = [...source.excludedStates,...source.excludedResults];
    const which = names.length===1 ? names[0] + ", the only possible violation" : "any violating state or result";
    return "Fresh runs cannot reach " + which + ". The model check still failed.";
  }
  if (source?.status === "endpoint-excluded" || source?.status === "path-excluded") {
    const name = source.status === "endpoint-excluded" ? source.traceExclusions.at(-1) : source.traceExclusions[0];
    return "Fresh runs cannot reach " + name + " on the model path. " + (observed(row.status) ?
      "SQLite violated the rule at " + (row.observed.result ?? row.observed.state) + " on another path." :
      "Other violations remain open.");
  }
  if (!observed(row.status)) {
    return row.status === "unreplayed" ? "No SQLite violation in the bounded search. The model failure remains open." :
      "SQLite replay " + row.status + ". The model violation remains unconfirmed.";
  }
  const where = row.observed.state + " (" + row.observed.trace.at(-1).atMs + " ms)";
  return row.status === "replayed" ? "SQLite reproduced the invariant violation at " + where + " on the projected path." :
    "SQLite violated the invariant at " + where + " in a separate search. The model path remains unconfirmed.";
}

// Cross-check the reported subsets against the same source proof. A
// terminal may have several candidate constructors under one public label.
function checkExclusions(source, trace) {
  if (!source || source.status === "unavailable") return;
  const excluded = new Set(source.proofExclusions);
  const absent = tag => excluded.has(tag);
  const label = s => s.viewVariant ? s.state+"."+s.viewVariant : s.state;
  const blocked = trace.map(s=>absent(s.state) ? s.state : label(s)).filter(absent);
  const results = source.candidateResults;
  const bare = source.candidateStates.filter(s=>!results.some(r=>r.startsWith(s+".")));
  const targets = [...bare,...results], last = label(trace.at(-1));
  const status = targets.every(absent) ? "all-excluded" : absent(last) ? "endpoint-excluded" :
    blocked.length ? "path-excluded" : "not-excluded";
  requireThat(source.status === status && targets.includes(last) && same(blocked,source.traceExclusions) &&
    same(source.candidateStates.filter(absent),source.excludedStates) &&
    same(results.filter(absent),source.excludedResults) &&
    [source.digest,source.certificate].every(h=>/^[a-f0-9]{64}$/.test(h)),
    "Inconsistent invariant exclusions");
}

// Before review presents a concrete violation, check the worker's build
// and reported observations. Unavailable evidence never excuses a violation.
export function checkViolation(contract, digest) {
  for (const claim of contract?.claims ?? []) {
    const x = claim.execution;
    if (!x) continue;
    const source = claim.sourceCheck;
    requireThat(x.status !== "disagreement" && (!observed(x.status) || !violationConflict(x.observed,source)),
      "Committed invariant violation contradicts source exclusions");
    checkExclusions(source,contract.trace);
    if (source?.digest) {
      requireThat((!digest || source.digest === digest) && (!x.digest || source.digest === x.digest),
        "Invariant exclusions are for a different build");
    }
    if (!observed(x.status) && !x.digest) continue;
    requireThat(claim.status === "violated" && claim.name.startsWith("Inv_") &&
      same(x.term,claim.term) && x.summary===violationSummary(x,source) &&
      (!digest || x.digest === digest), "Invariant execution is for a different claim or build");
    if (!observed(x.status)) continue;
    const trace = x.observed.trace;
    const inputs = trace.filter(s => s.input).map(s => ({ atMs:s.atMs, ...s.input }));
    const active = x.rows.filter(r => r.status === "Pending" || r.status === "Dispatched");
    requireThat(trace[0]?.input?.init && trace.at(-1).state === x.observed.state &&
      same(inputs, x.inputs) && same(x.observed.sent, x.rows.map(r => r.kind)) &&
      same(x.observed.pending, active.map(r => r.kind)) &&
      x.proof.holds === false && same(x.proof, evaluate(x.term, x.observed)),
      "Inconsistent invariant violation evidence");
    if (x.status === "replayed") {
      const last = contract.trace.at(-1);
      requireThat(!source?.traceExclusions?.length &&
        (!last.viewVariant || x.observed.result === last.state+"."+last.viewVariant) &&
        trace.length === contract.trace.length && trace.every((s,i) => modelStep(contract.trace[i],s)),
        "Invariant execution does not follow the model trace");
    }
  }
}

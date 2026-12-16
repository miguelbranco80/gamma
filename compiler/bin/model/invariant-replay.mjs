// A violation is a finite counterexample to the original state predicate.
// Ask the witness driver for its negation, then evaluate the original
// predicate again on the committed observations. Never change TLC's verdict.
import { requireThat, same } from "./load.mjs";
import { evaluate, modelStep } from "./witness-condition.mjs";
import { search } from "./witness-search.mjs";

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

export function violationSummary(row) {
  if (!observed(row.status)) {
    return row.status === "unreplayed" ? "No SQLite violation in the bounded search. The model failure remains open." :
      "SQLite replay " + row.status + ". The model violation remains unconfirmed.";
  }
  const where = row.observed.state + " (" + row.observed.trace.at(-1).atMs + " ms)";
  return row.status === "replayed" ? "SQLite reproduced the invariant violation at " + where + " on the projected path." :
    "SQLite violated the invariant at " + where + " in a separate search. The model path remains unconfirmed.";
}

// Before review presents a concrete violation, check the worker's build
// and reported observations. Unavailable evidence never excuses a violation.
export function checkViolation(contract, digest) {
  for (const claim of contract?.claims ?? []) {
    const x = claim.execution;
    if (!x || !observed(x.status)) continue;
    requireThat(claim.status === "violated" && claim.name.startsWith("Inv_") &&
      same(x.term,claim.term) && x.summary===violationSummary(x) &&
      (!digest || x.digest === digest), "Invariant execution is for a different claim or build");
    const trace = x.observed.trace;
    const inputs = trace.filter(s => s.input).map(s => ({ atMs:s.atMs, ...s.input }));
    const active = x.rows.filter(r => r.status === "Pending" || r.status === "Dispatched");
    requireThat(trace[0]?.input?.init && trace.at(-1).state === x.observed.state &&
      same(inputs, x.inputs) && same(x.observed.sent, x.rows.map(r => r.kind)) &&
      same(x.observed.pending, active.map(r => r.kind)) &&
      x.proof.holds === false && same(x.proof, evaluate(x.term, x.observed)),
      "Inconsistent invariant violation evidence");
    if (x.status === "replayed") {
      requireThat(trace.length === contract.trace.length && trace.every((s,i) => modelStep(contract.trace[i],s)),
        "Invariant execution does not follow the model trace");
    }
  }
}

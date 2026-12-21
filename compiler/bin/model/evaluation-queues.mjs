// An open expression check may require an enormous history. Ask for
// lower bounds only on counters already related to saved fields by the
// induction certificate. The new send on this step has not committed.
import { isolated } from "../core/solver.mjs";
import { and } from "./induction-logic.mjs";

export function queueRequirements(sites, model, pre, solve) {
  const questions = [];
  let script = "(set-option :timeout 400)\n" + model.header;
  for (const item of sites) {
    if (item.row.status !== "open" || !item.h.from) continue;
    const facts = model.states.get(item.h.from).facts;
    for (const { operation } of model.operations) {
      const name = "queued(" + operation + ")";
      if (!facts.some(f => f.a === name && f.op === "==")) continue;
      if (questions.length >= 16 || script.length >= (2 << 20)) break;
      const n = pre.get(item.h)[name];
      script += "(push 1)\n(assert " + item.failure + ")\n(minimize " + n + ")\n" +
        "(check-sat)\n(get-value (" + n + "))\n(pop 1)\n";
      questions.push({ item, operation, n });
    }
  }
  if (!questions.length || script.length >= (2 << 20)) return;
  // Optimizer output suggests candidates only. Keep counts as decimal
  // strings because mathematical request counters can exceed MAX_SAFE_INTEGER.
  const candidates = [];
  try {
    const answers = solve(script).replaceAll("\r", "").split("\n");
    if (answers.length !== 2 * questions.length) return;
    for (const [i, { item, operation, n }] of questions.entries()) {
      const pair = /^\(\((n\d+) ([1-9]\d{0,17})\)\)$/.exec(answers[2*i + 1]);
      if (answers[2*i] !== "sat" || pair?.[1] !== n || pair[2] === "1") continue;
      const atLeast = pair[2];
      const earlier = and([item.failure, "(< " + n + " " + atLeast + ")"]);
      candidates.push({ item, operation, atLeast, earlier });
    }
    if (!candidates.length) return;
    // A bogus candidate must not replace an open question or invalidate
    // existing evidence. Recheck every proposal without optimization.
    const checked = solve(model.header + candidates.map(({ earlier }) =>
      isolated(earlier)).join("")).replaceAll("\r","").split("\n");
    if (checked.length !== candidates.length) return;
    for (const [i, { item, operation, atLeast, earlier }] of candidates.entries()) {
      if (checked[i] !== "unsat") continue;
      if (BigInt(item.row.requiresQueued?.atLeast ?? 0) >= BigInt(atLeast)) continue;
      item.row.requiresQueued = { operation, atLeast };
      // Each compiled local or remote send allocates at least one ID.
      // IDs start at one. Even the next unused ID must remain safe.
      if (BigInt(atLeast) >= BigInt(Number.MAX_SAFE_INTEGER)) item.row.outsideStore = "attempt-id";
      else delete item.row.outsideStore;
      item.earlier = earlier; // include this condition in the replayable certificate
    }
  } catch { /* Optional probe. Keep the original open question. */ }
}

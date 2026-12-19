// An inductive postcondition talks only about successful decisions.
// Here the question is earlier: could a particular expression fail as
// soon as execution reaches it, before any assumption of success?
import { constants } from "node:buffer";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, invariant } from "./induction-logic.mjs";
import { queueRequirements } from "./evaluation-queues.mjs";
import { hash, requireThat } from "./load.mjs";

export const clock = (now, ms) => "(<= (- " + (Number.MAX_SAFE_INTEGER - ms) + ") " + now + " " +
  (Number.MAX_SAFE_INTEGER - ms) + ")";

// If L bounds every string read by this expression, the compiler
// supplied fixed + copies * L bounds the longest intermediate. Keep
// this environmental premise separate from the scalar failure goal.
export function checkText(item) {
  const { row, text } = item;
  if (!text || !["proved","clock-margin"].includes(row.status)) return;
  const { fixed, copies, joins } = text;
  const limit = constants.MAX_STRING_LENGTH;
  if (![fixed,copies,joins,limit].every(n => Number.isSafeInteger(n) && n >= 0) || !joins || fixed > limit) {
    row.status = "unsupported";
    delete row.marginMs;
    return;
  }
  const maxInput = copies ? Math.floor((limit - fixed) / copies) : limit;
  row.text = { fixed, copies, joins, limit, maxInput };
  if (maxInput < limit) row.status = "string-margin";
  item.tooLong = "(> (+ " + fixed + " (* " + copies + " " + maxInput + ")) " + limit + ")";
}

function safety(plan, model, check, solve, out, induction) {
  // Standalone views and migrations have their own solver header and no
  // state invariants, queue history or current clock.
  const standalone = model === null;
  if (plan.error) throw Error(plan.error);
  const header = standalone ? plan.smt : model.header;
  const alternatives = standalone ? [] : [...new Set(plan.constants.filter(x => Number.isSafeInteger(x) && x > 0))]
    .sort((a,b) => a - b).slice(0, 32);
  const sites = [], queries = [];
  const pre = new Map(model?.steps.map(s => [s.h, s.pre]));
  for (const [handler, h] of plan.handlers.entries()) {
    const valid = standalone ? h.domain : and([h.domain, h.valid, invariant(model.states.get(h.from), pre.get(h))]);
    for (const [index, site] of h.sites.entries()) {
      requireThat(sites.length < 2048, "Evaluation check budget exceeded");
      const { kind, label, line, when, safe } = site;
      const row = { handler, index, from: h.from, event: h.event, line, kind, label, status: "unsupported" };
      if (!safe && kind === "validator")
        row.reason = "Could not model the destination rule, the selected variant or the value of this field.";
      const before = and([valid, when]);
      const failure = safe && and([before, "(not " + safe + ")"]);
      const offset = queries.length;
      if (safe) queries.push(before, failure);
      sites.push({ row, h, offset, before, failure, text:site.text });
    }
  }
  const results = queries.length ? check(header, queries) : [];
  const margins = [];
  for (const item of sites) {
    if (!item.failure) continue;
    if (!results[item.offset]) item.row.status = "excluded";
    else if (!results[item.offset + 1]) item.row.status = "proved";
    else {
      item.row.status = "open";
      if (standalone) continue;
      // A valid clock can still be one millisecond short of overflow.
      // Try a sufficient margin taken from source constants. This
      // condition restricts only the clock at this decision.
      item.first = margins.length;
      for (const ms of alternatives) {
        const interval = clock(item.h.vars.now, ms);
        margins.push(and([item.before, interval]), and([item.failure, interval]));
      }
    }
  }
  const answers = margins.length ? check(header, margins) : [];
  for (const { row, first } of sites) {
    if (first === undefined) continue;
    const i = alternatives.findIndex((_,i) => answers[first + 2*i] && !answers[first + 2*i + 1]);
    if (i >= 0) {
      row.status = "clock-margin";
      row.marginMs = alternatives[i];
    }
  }

  for (const item of sites) checkText(item);
  // A queue bound for a numeric failure could miss an earlier string
  // failure in the same expression. Never conflate the two.
  if (!standalone) queueRequirements(sites.filter(s => !s.text), model, pre, solve);

  // Replay only the reported results. In particular, no other query
  // left an unsatisfiable assertion in scope when this check started.
  const goals = [];
  for (const { row, before, failure, h, earlier, tooLong } of sites) {
    if (row.status === "unsupported" || (row.status === "open" && !earlier)) continue;
    const numeric = earlier ?? (row.status === "excluded" ? before :
      row.marginMs ? and([failure, clock(h.vars.now, row.marginMs)]) : failure);
    const bad = tooLong ? "(or " + numeric + " " + tooLong + ")" : numeric;
    const where = h.from ? h.from + " on " + h.event : "init";
    const note = earlier ? "open, requires at least " + row.requiresQueued.atLeast + " earlier " +
      row.requiresQueued.operation + " requests queued" : row.status;
    goals.push("; " + where + " L" + row.line + " " + row.label + " (" + note + ")\n" + bad);
  }
  const rows = sites.map(s => s.row);
  let proof;
  if (goals.length) {
    const premise = standalone ? "; Declared input domains only. No reachable-state assumptions.\n" :
      "; Uses the retained facts checked in induction.smt2 SHA256 " + induction + "\n";
    const inventory=hash(JSON.stringify(rows));
    const script = premise + "; Listed checks SHA256 " + inventory + "\n" + header +
      "; Could one of these checks fail? Expect unsat.\n(assert (or\n" +
      goals.join("\n") + "\n))\n(check-sat)\n";
    requireThat(script.length < (16 << 20), "Evaluation certificate too large");
    requireThat(solve(script) === "unsat", "Failed to certify evaluation results");
    proof = { digest: hash(script), expected: ["unsat"], inventory };
    if (!standalone) proof.requires = induction;
    if (out) {
      proof.file = standalone ? "snapshot-evaluations.smt2" : "evaluations.smt2";
      writeFileSync(join(out, proof.file), script, { flag: "wx" });
    }
  }
  const count = status => rows.filter(s => s.status === status).length;
  return { status: "analyzed", proof, sites: rows,
    counts: { total: rows.length, proved: count("proved"), excluded: count("excluded"),
      clockMargin: count("clock-margin"), stringMargin: count("string-margin"), open: count("open"), unsupported: count("unsupported") },
    scope: standalone ?
      "Selected view and migration expressions over the declared primitive inputs, even for unreachable snapshots." :
      "Listed scalar calculations, selected value and destination checks and entry timer arithmetic on fresh paths with validated inputs. Applies before assuming success of the current decision.",
    limits: standalone ? [
      "Each row covers one calculation and its modeled checks. An open row may use an unreachable input. No migration compatibility, final storage validation or view correctness is established.",
      "String limits apply to each input in UTF-16 code units on this Node version with sufficient memory. Concatenated contents remain arbitrary.",
    ] : [
      "A proved row covers only that expression and its modeled checks. Excluded means the overapproximation ruled out reaching the site. An open query can be spurious.",
      "A calculation can fit and still fail a destination check. Each validator row checks one active field. Missing projections and unsupported checks supply no guarantee.",
      "requiresQueued is a necessary lower bound on requests queued in earlier committed decisions of the same fresh instance. It neither establishes reachability nor counts deliveries.",
      "Clock margins require the decision clock to be at least that many milliseconds inside both safe integer limits. They are sufficient, possibly larger than necessary.",
      "A string margin bounds each string entering this expression in UTF-16 code units. It assumes the same or larger Node string limit and sufficient memory. Joined contents are arbitrary. Any reported clock margin is also required.",
      "Incomplete for record updates, variants, strings, helper bodies and unsupported expressions. No whole-program totality, views, migrations, owner rules, recipient behavior or host arithmetic.",
    ] };
}

export function evaluations(...args) {
  try { return safety(...args); }
  catch (e) { return { status: "unverified", error: e.message.slice(0, 280) }; }
}

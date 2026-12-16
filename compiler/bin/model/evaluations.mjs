// An inductive postcondition talks only about successful decisions.
// Here the question is earlier: could a particular expression fail as
// soon as execution reaches it, before any assumption of success?
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, invariant } from "./induction-logic.mjs";
import { queueRequirements } from "./evaluation-queues.mjs";
import { hash, requireThat } from "./load.mjs";

const clock = (now, ms) => "(<= (- " + (Number.MAX_SAFE_INTEGER - ms) + ") " + now + " " +
  (Number.MAX_SAFE_INTEGER - ms) + ")";

function safety(plan, model, check, solve, out, induction) {
  const alternatives = [...new Set(plan.constants.filter(x => Number.isSafeInteger(x) && x > 0))]
    .sort((a,b) => a - b).slice(0, 32);
  const sites = [], queries = [];
  const pre = new Map(model.steps.map(s => [s.h, s.pre]));
  for (const [handler, h] of plan.handlers.entries()) {
    const valid = and([h.domain, h.valid, invariant(model.states.get(h.from), pre.get(h))]);
    for (const [index, site] of h.sites.entries()) {
      requireThat(sites.length < 2048, "Evaluation check budget exceeded");
      const { kind, label, line, when, safe } = site;
      const row = { handler, index, from: h.from, event: h.event, line, kind, label, status: "unsupported" };
      const before = and([valid, when]);
      const failure = safe && and([before, "(not " + safe + ")"]);
      const offset = queries.length;
      if (safe) queries.push(before, failure);
      sites.push({ row, h, offset, before, failure });
    }
  }
  const results = queries.length ? check(model.header, queries) : [];
  const margins = [];
  for (const item of sites) {
    if (!item.failure) continue;
    if (!results[item.offset]) item.row.status = "excluded";
    else if (!results[item.offset + 1]) item.row.status = "proved";
    else {
      item.row.status = "open";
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
  const answers = margins.length ? check(model.header, margins) : [];
  for (const { row, first } of sites) {
    if (first === undefined) continue;
    const i = alternatives.findIndex((_,i) => answers[first + 2*i] && !answers[first + 2*i + 1]);
    if (i >= 0) {
      row.status = "clock-margin";
      row.marginMs = alternatives[i];
    }
  }

  queueRequirements(sites, model, pre, solve);

  // Replay only the reported results. In particular, no other query
  // left an unsatisfiable assertion in scope when this check started.
  const goals = [];
  for (const { row, before, failure, h, earlier } of sites) {
    if (row.status === "unsupported" || (row.status === "open" && !earlier)) continue;
    const bad = earlier ?? (row.status === "excluded" ? before :
      row.status === "clock-margin" ? and([failure, clock(h.vars.now, row.marginMs)]) : failure);
    const where = h.from ? h.from + " on " + h.event : "init";
    const note = earlier ? "open, requires at least " + row.requiresQueued.atLeast + " earlier " +
      row.requiresQueued.operation + " requests queued" : row.status;
    goals.push("; " + where + " L" + row.line + " " + row.label + " (" + note + ")\n" + bad);
  }
  let proof;
  if (goals.length) {
    const script = "; Uses the retained facts checked in induction.smt2 SHA256 " + induction + "\n" +
      model.header + "; Could one of these checks fail? Expect unsat.\n(assert (or\n" + goals.join("\n") + "\n))\n(check-sat)\n";
    requireThat(script.length < (16 << 20), "Evaluation certificate too large");
    requireThat(solve(script) === "unsat", "Failed to certify evaluation results");
    proof = { digest: hash(script), requires: induction, expected: ["unsat"] };
    if (out) {
      proof.file = "evaluations.smt2";
      writeFileSync(join(out, proof.file), script, { flag: "wx" });
    }
  }
  const rows = sites.map(s => s.row);
  const count = status => rows.filter(s => s.status === status).length;
  return { status: "analyzed", proof, sites: rows,
    counts: { total: rows.length, proved: count("proved"), excluded: count("excluded"),
      clockMargin: count("clock-margin"), open: count("open"), unsupported: count("unsupported") },
    scope: "Listed scalar calculations, selected value checks and entry timer arithmetic on fresh paths with validated inputs. Applies before assuming success of the current decision.",
    limits: [
      "A proved row covers only that expression and its modeled checks. Excluded means the overapproximation ruled out reaching the site. An open query can be spurious.",
      "requiresQueued is a necessary lower bound on requests queued in earlier committed decisions of the same fresh instance. It neither establishes reachability nor counts deliveries.",
      "Clock margins require the decision clock to be at least that many milliseconds inside both safe integer limits. They are sufficient, possibly larger than necessary.",
      "Incomplete for record updates, variants, strings, helper bodies and unsupported expressions. No whole-program totality, views, migrations, owner rules, recipient behavior or host arithmetic.",
    ] };
}

export function evaluations(...args) {
  try { return safety(...args); }
  catch (e) { return { status: "unverified", error: e.message.slice(0, 280) }; }
}

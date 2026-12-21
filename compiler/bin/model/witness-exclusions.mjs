// Optional negative check. The compiler sends the very module used for
// the bounded search. Never reopen the Gamma source or infer reachability
// from failure to exclude a state.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { induct } from "./induction.mjs";
import { checkSourceGuards } from "./guard-source.mjs";
import { checkDecisions, CoverageError } from "./decision-coverage.mjs";
import { checkSourceAssignments } from "./assignment-source.mjs";
import { witnessReplies } from "./admitted-replies.mjs";
import { hash, requireThat } from "./load.mjs";

try {
  const plan = JSON.parse(readFileSync(0, "utf8"));
  plan.digest = hash(plan.source);
  checkDecisions(plan);
  // The word witness has its own sequence variables and equations.
  // Those equations are outside the additional scalar comparison.
  // Never use them as premises for a claim of independent agreement.
  const words = /^\(declare-const w\d+_\d+ \(Seq Int\)\)$/m.test(plan.smt);
  if (!words) plan.guards = checkSourceGuards(plan);
  delete plan.source;
  const dir = process.argv[2];
  // This is still one induction over every incoming transition. Only
  // the exact guarded reply handler can assume exchange admission. If a
  // stronger query exceeds its budget, try the original projection.
  let result, skipped;
  if (!words && plan.replyGuards?.length) {
    try {
      plan.assignments = checkSourceAssignments(plan);
      const prove = options => {
        const admitted = witnessReplies(plan, options);
        if (!admitted) return;
        // Keep the original, sealed exits and assignments. The reply
        // analysis may only add assumptions with their dependencies.
        const conditions = { header:admitted.plan.smt, checks:admitted.checks,
          domains:admitted.plan.handlers.map(h=>h.domain) };
        const proof = induct(plan,dir,{statesOnly:true,conditions});
        return { ...proof, admissions: admitted.evidence };
      };
      // A sole guarded launch need not be the last guarded call.
      // Keep that first link even if a later proof exceeds its budget.
      for (const options of [{initial:true,live:true},{initial:true},{live:true}]) {
        try {
          result = prove(options);
          if (result) break;
        } catch (e) {
          if (e instanceof CoverageError) throw e;
          skipped = "One link to saved fields was unavailable. " + e.message.slice(0, 140);
        }
      }
      result ??= prove();
    } catch (e) {
      if (e instanceof CoverageError) throw e;
      skipped = "Omitted reply admission from witness induction. " + e.message.slice(0, 140);
    }
  }
  result ??= induct(plan, dir, { statesOnly: true });
  if (skipped) result.gaps.push(skipped);
  const { digest, proof, states } = result;
  requireThat(states.every(s => typeof s.excluded === "boolean"), "Missing source exclusion");
  // Send one row per state and per projected terminal result. Rust
  // requires the complete table before accepting a negative result.
  const rows = states.map(s => s.tag + (s.excluded ? " excluded" : " open"));
  const prefix = "saved.#returns.";
  for (const { tag, slots } of plan.states) {
    const state = states.find(s => s.tag === tag);
    for (const key of Object.keys(slots).filter(k => k.startsWith(prefix))) {
      const name = key.slice(prefix.length);
      const excluded = state.excluded || state.facts.some(f => f.a === key && f.op === "==" && f.b === false);
      (state.results ??= []).push({ name, excluded });
      rows.push(tag + "." + name + (excluded ? " excluded" : " open"));
    }
  }
  if (dir) writeFileSync(join(dir, "witness-states.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  const rules = new Set(result.admissions?.sites.flatMap(s => s.rules.map(r => r.name)));
  const assumptions = [...rules].sort().map(name => "@enforce " + name);
  console.log([digest, proof.digest, ...assumptions, ...rows].join("\n"));
} catch (error) {
  console.error(error.message.slice(0, 240));
  process.exitCode = 2;
}

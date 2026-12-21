// Optional negative check. The compiler sends the very module used for
// the bounded search. Never reopen the Gamma source or infer reachability
// from failure to exclude a state.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { induct, prepareSource } from "./induction.mjs";
import { checkSourceGuards } from "./guard-source.mjs";
import { checkSourceAssignments } from "./assignment-source.mjs";
import { witnessReplies } from "./admitted-replies.mjs";
import { requireThat } from "./load.mjs";

try {
  const plan = prepareSource(JSON.parse(readFileSync(0, "utf8")));
  // The word witness has its own sequence variables and equations.
  // Those equations are outside the additional scalar comparison.
  // Never use them as premises for a claim of independent agreement.
  const words = /^\(declare-const w\d+_\d+ \(Seq Int\)\)$/m.test(plan.smt);
  if (!words) plan.guards = checkSourceGuards(plan);
  delete plan.source;
  const dir = process.argv[2];
  // Qualify the available links once. A failed proof or budget overrun
  // must remain visible, never start a new induction with different links.
  let admitted;
  if (!words && plan.replyGuards?.length) {
    plan.assignments = checkSourceAssignments(plan);
    admitted = witnessReplies(plan);
  }
  const conditions = admitted && { header:admitted.plan.smt, checks:admitted.checks,
    domains:admitted.plan.handlers.map(h=>h.domain) };
  const result = induct(plan,dir,{statesOnly:true,conditions});
  if (admitted) result.admissions=admitted.evidence;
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

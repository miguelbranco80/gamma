// Optional negative check. The compiler sends the very module used for
// the bounded search. Never reopen the Gamma source or infer reachability
// from failure to exclude a state.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { induct } from "./induction.mjs";
import { hash, requireThat } from "./load.mjs";

try {
  const plan = JSON.parse(readFileSync(0, "utf8"));
  plan.digest = hash(plan.source);
  delete plan.source;
  const dir = process.argv[2];
  const result = induct(plan, dir, { statesOnly: true });
  const { digest, proof, states } = result;
  requireThat(states.every(s => typeof s.excluded === "boolean"), "Missing source exclusion");
  if (dir) writeFileSync(join(dir, "witness-states.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  // A complete row for each declared state. Rust verifies the table
  // against the current schema before trusting any negative result.
  const rows = states.map(s => s.tag + (s.excluded ? " excluded" : " open"));
  console.log([digest, proof.digest, ...rows].join("\n"));
} catch (error) {
  console.error(error.message.slice(0, 240));
  process.exitCode = 2;
}

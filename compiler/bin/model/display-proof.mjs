// The two-release review already loads both generated machines with guards.
// Bind the structural proof to those builds. No sampled path is a premise.
import { spawnSync } from "node:child_process";
import { hash, requireThat, same } from "./load.mjs";

export function displayProof(compiler, files, evidence) {
  const { proof, search } = evidence;
  if (proof?.status !== "unverified" || search?.status !== "sampled" || search.enforcement !== "included") return;
  if (evidence.cutoffPair?.status === "changed" || evidence.sourceReplay?.change || evidence.boundReplay?.trials.some(t => t.change)) return;
  const { before, after } = search;
  if (![before, after].every(s => s?.version === 1 && s.views?.length && s.ignoredEnforcements === 0)) return;
  try {
    const run = spawnSync(compiler, ["__display-plan", ...files], {
      encoding: "utf8", timeout: 20_000, maxBuffer: 16 * 1024 * 1024,
    });
    if (run.error) throw run.error;
    requireThat(run.status === 0 && !run.stderr.trim(), run.stderr.trim() || "No display proof");
    const plan = JSON.parse(run.stdout);
    requireThat(Array.isArray(plan.omitted) && Array.isArray(plan.pairs) && typeof plan.common === "string",
      "Incomplete display proof");
    for (const [which, name, index] of [["before", "previous", 0], ["after", "current", 1]]) {
      const digest = hash(plan[which]);
      const checked = [proof[which], evidence[name + "Induction"], evidence[name + "Executions"]?.program];
      requireThat(files[index] === search[which].file && digest === search[which].digest &&
        checked.every(s => !s?.digest || s.digest === digest), "Build changed during display comparison");
    }
    requireThat(same(before.views, after.views) && before.enforcements === after.enforcements,
      "View or enforcement declarations disagree");
    const flags = plan.entryFlags ?? [];
    requireThat(Array.isArray(flags) && flags.every(x => typeof x === "string"), "Incomplete entry markers");
    return {
      status: "proved", proven: ["freshDisplayEquivalence"], enforcement: "included",
      before: before.digest, after: after.digest, commonDigest: hash(plan.common),
      views: before.views, pairs: plan.pairs, omittedTerminalValues: plan.omitted,
      ...(flags.length && { omittedEntryFlags: flags }),
      scope: "Fresh generated decisions agree on declared views, completion status and terminal tags, ordered sends and emissions, cancellation, timers, deferral and executable guards.",
      assumptions: [
        "Same valid inputs, deliveries, safe clock readings and attempt IDs. Trusts the compiler and the proof transformations.",
        "Assumes sufficient resources for values, serialization and storage. Both versions may fail.",
      ],
      limits: [
        "Acknowledgments, client.get(), runner.getState() and traces can expose different state, including terminal values.",
        ...(flags.length ? ["StepResult.entered can differ on idle self-transitions. The listed branches need not be reachable."] : []),
        "Omitted terminal values are outside the proof. No difference or reachable transition is inferred.",
        "No guarantee of successful evaluation or eventual completion. Excludes saved rows, upgrades, diagnostics, host code, external outcomes and static claims.",
      ],
    };
  } catch (error) {
    return { status: "unverified", proven: [], reason: error.message };
  }
}

export function displayProofLines(proof) {
  if (proof?.status !== "proved") return [];
  const flags = proof.omittedEntryFlags;
  const entry = flags?.length === 1 && flags[0].length <= 40 ? " (" + flags[0] + ")" : "";
  return [
    "Fresh starts with identical valid inputs · Proved equal declared views, completion status, ordered outputs and guards.",
    flags?.length
      ? "Raw state and entry flags" + entry + " may differ. Both builds can fail. No upgrade guarantee."
      : "Acknowledgments and getState() can expose different state. Both programs can fail. No upgrade guarantee.",
  ];
}

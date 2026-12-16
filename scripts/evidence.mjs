// The source checker and the archive must agree before CI reports coverage.
import { isDeepStrictEqual } from "node:util";
import { sendCoverage } from "./send-evidence.mjs";
import { tlcSummary } from "@gamma/cli/tlc.mjs";

// Check graph completeness against the final TLC summary. Dashed
// stuttering edges in TLC 2.19 carry no input and do not count.
export function controlArchive(report, dot, log) {
  const { states, success } = tlcSummary(log, 0);
  const summary = log.split(/\r?\n/).findLast(l => l.includes(" distinct states found"));
  const generated = Number(summary?.split(" ")[0].replaceAll(",", ""));
  const init = [...log.matchAll(/^Finished computing initial states: ([\d,]+) (?:distinct states? generated|states generated, with ([\d,]+) of them distinct) at /gm)];
  if (init.length !== 1) return false;
  const paths = Number(init[0][1].replaceAll(",", ""));
  const roots = Number((init[0][2] ?? init[0][1]).replaceAll(",", ""));
  return success && states === report.distinctStates && report.inputCoverage?.states === states &&
    Number.isSafeInteger(paths) && roots >= 1 && roots <= paths && roots <= states &&
    (report.inputCoverage.initialPaths ?? 1) === paths && (report.inputCoverage.initialStates ?? 1) === roots &&
    (dot.match(/^-?\d+ \[label=".*",style = filled\]$/gm) ?? []).length === roots &&
    report.inputCoverage.edges === generated - paths &&
    (dot.match(/^-?\d+ \[label="/gm) ?? []).length === states &&
    (dot.match(/^-?\d+ -> -?\d+ \[label="/gm) ?? []).length === generated - paths;
}

export function modelCoverage({ name, file, required, rules = {}, fair = [] }, report) {
  const sends = sendCoverage(name, report);
  const timers = report?.projection?.timerDeclarations;
  const bounds = Array.isArray(timers) && timers.some(t => t?.deferred === true)
    ? { instances: 1, maxDeferred: 4, maxDeferredCallers: 2, maxDeferredTimers: 2 }
    : { instances: 1, maxDeferred: 2 };
  const ok = sends !== null && report?.schema === 1 && report.status === "bounded" && report.file === file &&
    Number.isSafeInteger(report.distinctStates) && report.distinctStates > 0 &&
    isDeepStrictEqual(report.bounds, bounds) &&
    report.inputCoverage?.states === report.distinctStates &&
    Number.isSafeInteger(report.inputCoverage.edges) && report.inputCoverage.edges >= report.distinctStates &&
    Number.isSafeInteger(report.inputCoverage.inputs) && report.inputCoverage.inputs >= 0 &&
    report.inputCoverage.inputs <= report.inputCoverage.edges &&
    Array.isArray(report.inputCoverage.openGuards) && report.inputCoverage.openGuards.every(g =>
      Number.isSafeInteger(g?.line) && g.line > 0 && typeof g.source === "string" && g.source.length > 0) &&
    Array.isArray(report.claims) && report.claims.every(c => c.status === "bounded" && c.line > 0) &&
    report.inputCoverage.invariantChecks === report.distinctStates * report.claims.filter(c => c.name?.startsWith("Inv_")).length &&
    report.inputCoverage.progressChecks === report.claims.filter(c => c.name?.startsWith("Live_")).length &&
    Array.isArray(report.witnesses) && report.witnesses.every(w => w.status === "reached" && Array.isArray(w.trace) && w.trace.length) &&
    report.inputCoverage.witnessSteps === report.witnesses.reduce((n, w) => n + w.trace.length, 0) &&
    required.every(key => report.claims.filter(c => c.name === key).length === 1) &&
    Array.isArray(report.runtimeOnly) && Object.entries(rules).every(([name, target]) =>
      report.runtimeOnly.filter(r => r.name === name && r.target === target && r.line > 0).length === 1) &&
    report.diagnostics?.length === 0 && report.limitations?.length > 0 &&
    Array.isArray(report.assumptions) && Array.isArray(report.weakFairness) &&
    isDeepStrictEqual(report.assumptions.map(a => a.name).filter(n => n.startsWith("fair ")).sort(),
      fair.map(name => "fair " + name).sort());
  if (!ok) return { name: "Evidence " + name, ok: false };
  return {
    name: "Evidence " + name, ok, program: name, states: report.distinctStates, ...sends,
    inputs: report.inputCoverage.inputs, edges: report.inputCoverage.edges,
    rules: report.runtimeOnly.length, claims: report.claims.length, assumptions: report.assumptions.length, fairness: report.weakFairness.length,
    fair, report: name + "/report.json",
  };
}

export function renderSummary(results) {
  const failed = results.filter(r => !r.ok);
  const summary = ["## Gamma verification", "",
    failed.length ? "**Failed** · " + failed.map(r => r.name).join(", ") : "**Passed** · " + results.length + " checks",
    "", "### Single-machine TLC checks", "",
    "Each row covers one instance with at most two queued caller inputs. Programs that defer timer firings have two additional timer slots in the same FIFO. Each eligible input needs a labelled successor in its state. An input can have several branches. The edge count also includes clock and terminal steps. Runtime rules are checked during execution and excluded from the TLC property count. Open the named directory’s `report.json` for assumptions, fairness conditions and replay.",
    "", "| Program | States | Properties | Assumptions | Fairness clauses | Runtime rules | Eligible inputs | Edges |", "|---|---:|---:|---:|---:|---:|---:|---:|"];
  for (const r of results.filter(r => r.program && r.ok)) {
    summary.push(`| ${r.program} | ${r.states} | ${r.claims} | ${r.assumptions} | ${r.fairness} | ${r.rules} | ${r.inputs} | ${r.edges} |`);
  }
  const requests = results.filter(r => r.program && r.ok && r.sendRules);
  if (requests.length) {
    const sum = key => requests.reduce((total, r) => total + r[key], 0);
    summary.push("", "### Outgoing values before execution", "",
      `The source analysis established ${sum("sendRules")} request rules at ${sum("sites")} constructions in ${requests.length} programs. It compared ${sum("comparisons")} fields or complete records. This is conditional on evaluation in a fresh instance. A retry may have its own construction on the same line. Storage, incoming evidence and actual delivery need separate checks.`,
      "", "| Program | Rules | Sends and calls | Field and record comparisons |", "|---|---:|---:|---:|");
    for (const r of requests) summary.push(`| ${r.program} | ${r.sendRules} | ${r.sites} | ${r.comparisons} |`);
  }
  const promises = results.filter(r => r.ok && r.fair?.length);
  if (promises.length) {
    summary.push("", "### Replies assumed to arrive while continuously enabled", "");
    for (const r of promises) summary.push("- " + r.program + " requires " + r.fair.join(" and ") + ".");
  }
  for (const r of results.filter(r => r.goals && r.ok)) {
    summary.push("", "### Request proofs", "",
      `Lean checked ${r.goals} theorems over ${r.checks} command projections and ${r.controls} paired controls. Each control proves rejection before and admission after one change. Compiled predicates and Lean agree in ${r.cases} comparisons. Pairing the changed publisher with the original proof exposes ${r.disagreements} different answers. See requests/report.json. The history theorem assumes a current base comparison and fresh revisions.`);
  }
  const verified = results.filter(r => r.verifiedOutcome && r.ok);
  if (verified.length) {
    summary.push("", "### Outcomes checked by gamma verify", "",
      "Each fresh order ran directly and after a lost reply. CI inspected the worker claim, recipient row, replacement boot and public result. Each model uses one order and at most one delayed delivery. The live provider remains an integration assumption.",
      "", "| Rule | Argument copies | Recipient states | Orders | SQLite histories | Altered archives rejected |",
      "|---|---:|---:|---:|---:|---:|");
    for (const item of verified) summary.push(
      `| ${item.verifiedOutcome} | ${item.copies} | ${item.states} | ${item.orders} | ${item.histories} | ${item.rejected} |`);
    summary.push("", "See verified-outcomes/ for the promises, generated clients, models and databases.");
  }
  for (const r of results.filter(r => r.outcomeCases && r.ok)) {
    summary.push("", "### Observable business outcomes", "",
      `The ${r.models} standard policy checks abstract the payment ID. The original client check compares the outgoing ID with the order. In ${r.recipientRuns} additional TLC runs a separate model kept sampled values and recipient rows. It caught both the wrong ID and a duplicate commit. See outcomes/model.`,
      "", `For Payout and Pi we ran ${r.outcomeCases} local recipient histories with ${r.kills} process kills. The audit found ${r.violations} expected violations. A crash before a debit ended in review and remains inconclusive.`,
      "", `The gamma audit command independently classified all ${r.auditedHistories} captured histories. See outcomes/cli for the inputs and verdicts.`,
      "", `Lean proved unique, authorized commits for a model with fixed approvals and atomic insertion. SQLite agreed on ${r.comparisons} short payment histories. Weakening receipt lookup kept every ledger unchanged and gave ${r.stale} false acknowledgments. See outcomes/decisions, outcomes/histories and outcomes/proof.`);
  }
  for (const r of results.filter(r => r.workerModels && r.ok)) {
    summary.push("", "### Managed worker", "",
      `TLC checked ${r.workerModels} finite applications and ${r.controls} model controls. SQLite agreed on ${r.snapshots} projected snapshots and ${r.deliveries} separate deliveries. A changed payment ID passed the projection and failed the independent request check. See worker/results.json and each comparison.json.`);
  }
  for (const r of results.filter(r => r.fairnessRuns && r.ok)) {
    summary.push("", "### What eventual termination depends on", "",
      `In ${r.fairnessRuns} additional TLC runs we varied seven groups of weak fairness assumptions. Every tested program needs the driver to run, notifications to arrive, the worker to restart and faults eventually to stop. See each worker/*/cooperation/report.json for the minimal sets for Settles.`,
      "", "| Application | Starting states | Additional progress assumptions |", "|---|---|---|",
      "| Deadline | Waiting | Timer becomes due, or the lease expires and a live call returns or times out |",
      "| Proposal | Delaying, Recording, Looking | Timer becomes due, lease expires, reply or local timeout |",
      "| Payout | Paying, Checking | Lease expires and a reply or local timeout |",
      "| Parallel | Waiting | Lease expires and a reply or local timeout |",
      "", "Each promise concerns continuously enabled actions. Human approval and successful business outcomes remain optional.");
  }
  for (const r of results.filter(r => r.schedule && r.ok)) {
    summary.push("", "### Wake selection", "",
      `Lean checked ${r.schedule} for fixed row sets and arbitrary integer times. SQLite reproduced ${r.witnesses} proved counterexamples to changed rules. This trusts the translation and excludes callback delivery. See wake/report.json.`);
  }
  for (const r of results.filter(r => r.schedule && r.ok && r.samples)) {
    summary.push("", `Lean checked ${r.samples} captured SQLite answers against full row sets. Limiting the query to one dispatched call left the abstract predicates unchanged but made ${r.truncated} answers incorrect. See wake/observed/observations.json. The fixture and row encoding remain trusted.`);
  }
  const owners = results.filter(r => r.owner && r.ok);
  if (owners.length) {
    summary.push("", "### Owner policies", "",
      "These runs add a separately reviewed policy to the same program. Inspect `policy-*/owner.policy` and the positive paths in `report.json`. A reachable model path can still depend on abstract data.",
      "", "| Program | States | Added properties | Required paths |", "|---|---:|---:|---:|");
    for (const r of owners) summary.push(`| ${r.owner} | ${r.states} | ${r.checks} | ${r.paths} |`);
  }
  for (const { projections } of results.filter(r => r.ok && r.projections)) {
    const sum = key => projections.reduce((n, pair) => n + pair[key], 0);
    summary.push("", `Each of the ${sum("observedStates")} policy states retained the choices of its corresponding ordinary state across ${projections.length} programs. Checked ${sum("observedEdges")} transitions and ${sum("fairnessGroups")} weak fairness groups. See policy-graphs.json. A mistake shared by both exports can still pass.`);
  }
  for (const r of owners) {
    for (const w of r.windows ?? []) {
      const length = w.durationMs % 86_400_000 === 0 ? w.durationMs / 86_400_000 + " days" : w.durationMs + " ms";
      summary.push("", `- ${r.owner} checks ${w.operation} against one deadline set ${length} after first issue. This covers the source decisions in the model. Recipient retention is an external assumption.`);
    }
  }
  const combined = results.filter(r => r.pair && r.ok);
  if (combined.length) {
    summary.push("", "### Two clients and a shared recipient", "",
      "Two distinct tickets have fixed owners. Reassignment and rollback are outside the model. Each store has one worker. TLC explores interleavings. SQLite replays selected histories with sampled recipient answers. The recipient model and progress assumptions live under `pair-*/`.",
      "", "| Application | Stores | States | Histories | Replayed steps |", "|---|---:|---:|---:|---:|");
    for (const r of combined) summary.push(`| ${r.pair} | ${r.workers} | ${r.states} | ${r.histories} | ${r.steps} |`);
  }
  summary.push("", "### How to read the other checks", "",
    "- `counter-proof/Graph.lean` counts new pending payments on every finite path of the imported PayoutFlow graph. Graph extraction remains trusted. `Counter.lean` checks the arithmetic extracted from the owner model for arbitrary natural inputs. `Generation.lean` checks a conditional equivalence for weak fairness.",
    "- `counter-proof/Retention.lean` checks when one key suffices. For six days to send and seven days of atomic retention, every copy must reach the commit decision within one day for a universal uniqueness guarantee based only on these bounds. Alternatively the recipient can reject at the original cutoff. Neither premise is measured here.",
    "- `proofs/report.json` covers the exported payment calculation and four argument selectors. It trusts the translation to Lean.",
    "- `public-*/report.json` covers finite examples and all declared answer variants for each task. Public contracts, arguments and views are checked separately from TLC.",
    "- `payments/report.json` covers the sampled two-caller model and SQLite replay. A passing negative control means the expected failure was detected.",
    "- Process tests use local recipients. Production evidence, caller authentication and external availability remain integration responsibilities.",
    "", "### All checks", "",
    ...results.map(r => "- " + (r.ok ? "PASS" : "**FAIL**") + "  " + r.name +
      (r.states ? " (" + r.states + " states explored)" : "")));
  return summary.join("\n") + "\n";
}

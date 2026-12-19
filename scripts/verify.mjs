// Local and CI use the same gates. Pin the required contract outside the
// implementation. Verification must fail when a promised rule disappears.
import { pairs, controls, evidence as pairEvidence, histories } from "./pairs.mjs";
import { controlArchive, modelCoverage, renderSummary } from "./evidence.mjs";
import { policies, policyCoverage, windowOptions } from "./policies.mjs";
import { examples, committedExamples } from "./witness-evidence.mjs";
import { requireSends } from "./send-evidence.mjs";
import { comparePolicies } from "./policy-graphs.mjs";
import { requestEvidence } from "./request-evidence.mjs";
import { workerEvidence, scheduleEvidence } from "./worker-evidence.mjs";
import { verifyCapturedHistories, verifyOutcomes } from "./verify-outcomes.mjs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { availableParallelism } from "node:os";

import { coreChecks } from "./core-checks.mjs";
import { selection, runGroups, partialSummary, testArguments } from "./verify-groups.mjs";

const selected = selection(process.argv.slice(2));
const root = path.resolve(import.meta.dirname, "..");
process.chdir(root);
const dir = "gamma-reports";
mkdirSync(dir, { recursive: true });
const out = mkdtempSync(path.join(dir, "verify-"));
const gamma = "compiler/bin/gamma";
const programs = [
  {
    file: "04-bench/exp5-publish/publish.gamma", name: "Publish", fair: ["Catalog.publish"],
    required: ["Live_finish_commit"],
    rules: {
      inspect_input: "Objects.inspect", inspect_result: "Objects.inspect::Present", original_edit: "Catalog.publish",
      own_revision: "Catalog.publish::Decided", decision_matches: "Catalog.publish::Decided",
    },
  },
  {
    file: "04-bench/exp5-publish/indexer.gamma", name: "Indexer",
    required: ["Live_check_write"],
    rules: {
      read_queued: "Repository.current from Catalog.publish", write_queued: "Repository.apply from Catalog.publish",
      find_queued: "Repository.find from Catalog.publish",
      compare_base: "Repository.apply", located_edit: "Repository.find::Known", answered_edit: "Catalog.publish::Decided",
    },
  },
  {
    file: "04-bench/exp4-payments/payout.gamma",
    name: "Payout",
    required: ["Live_resolve_post"],
  },
  {
    file: "04-bench/exp4-payments/payout-v2.gamma",
    name: "PayoutV2",
    rules: {
      approved_order: "Approvals.check", post_order: "Bank.post", lookup_order: "Bank.lookup",
      ledger_order: "Ledger.record", own_receipt: "Ledger.record::Recorded",
    },
    required: ["Live_resolve_post"],
  },
  {
    file: "04-bench/exp4-payments/writer.gamma",
    name: "Writer",
    rules: { queued_batch: "Storage.write from Ledger.record", queued_item: "Storage.watch from Ledger.record" },
    required: ["Live_find_receipt"],
  },
  {
    file: "04-bench/exp1-scheduler/scheduler.gamma",
    name: "TaskScheduler",
    fair: ["ChildRuntime.cancel_child::Drained"],
    binding: "task-scheduler.ts",
    required: ["Inv_no_terminal_with_live_child", "Inv_completed_requires_approval",
      "Live_running_eventually_progresses", "Live_draining_eventually_finishes",
      "Live_approval_eventually_finishes"],
  },
  {
    file: "04-bench/exp2-payout/payout.gamma",
    name: "PayoutFlow",
    fair: ["Checks.cancel_budget::Drained", "Checks.cancel_compliance::Drained"],
    binding: "payout-flow.ts",
    rules: {
      budget_order: "Checks.run_budget", compliance_order: "Checks.run_compliance",
      budget_target: "Checks.cancel_budget", compliance_target: "Checks.cancel_compliance",
      authorized_payment: "Bank.bank_payout", lookup_target: "Bank.bank_lookup",
    },
    required: ["Inv_no_terminal_with_live_check", "Inv_paid_requires_approval",
      "Inv_checks_keep_requests", "Inv_drains_keep_requests", "Inv_requests_have_handles",
      "Live_checking_eventually_progresses", "Live_draining_eventually_finishes",
      "Live_approval_eventually_finishes", "Live_settling_eventually_finishes"],
  },
  {
    file: "compiler/starter/main.gamma", name: "Dispatch", required: [],
    rules: { original_parcel: "Desk.issue" },
  },
  {
    file: "04-bench/exp6-first-use/files/main.gamma", name: "Archive", required: ["Inv_archive_evidence"],
    rules: {
      inspect_target: "Vault.inspect", lookup_target: "Vault.lookup", destination: "Vault.publish",
      stored_digest: "Vault.publish::Stored", recovered_digest: "Vault.lookup::Found",
    },
  },
  {
    file: "04-bench/exp6-first-use/print/main.gamma", name: "PrintJob", required: [],
    rules: { correct_job: "Spool.create", correct_lookup: "Spool.inspect" },
  },
  {
    file: "04-bench/exp6-first-use/rooms/main.gamma", name: "Reserve", required: [],
    rules: { same_room: "Calendar.check", same_request: "Calendar.claim", same_slot: "Calendar.lookup" },
  },
  {
    file: "04-bench/exp2-payout/tests/fixtures/transfer.gamma",
    name: "Transfer",
    required: ["Live_resolve_write"],
  },
  {
    file: "04-bench/exp2-payout/tests/fixtures/drain.gamma",
    name: "Drain",
    fair: ["Compliance.cancel::Drained"],
    required: ["Inv_no_early_exit", "Inv_failure_is_not_cancellation", "Live_finish_drain"],
  },
];
const results = [];
function gate(name, cmd, ...args) {
  console.log("\n== " + name + " ==");
  const commandArgs = cmd === process.execPath ? testArguments(args, availableParallelism()) : args;
  const run = spawnSync(cmd, commandArgs, { stdio: "inherit" });
  if (run.error) console.error(run.error);
  results.push({ name, ok: run.status === 0 });
  return run.status === 0;
}

function annotate(file, line, message) {
  console.error(file + ":" + line + "  " + message);
  if (process.env.GITHUB_ACTIONS === "true") {
    const text = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
    console.log("::error file=" + file + ",line=" + (line || 1) + "::" + text);
  }
}
// Review changes to these files separately from the programs. A shared
// fixture must not silently drift in the same direction as the implementation.
const publicChecks = [
  {
    dir: "04-bench/exp4-payments", tasks: ["payout", "payout-v2"], events: 12,
    contract: "1515ea78245bb68027991240a117ec0f68b7e04ae4b969c415b2b0ef5aa1e631",
    examples: "b45a0ef6c034e22342086e4f93bd234917d5b316d77fac0afa63747bebe86d40",
  },
  {
    dir: "04-bench/exp5-publish", tasks: ["publish"], events: 7,
    contract: "3da5cbcd52e6d3261751bd98204482f8331204e1635d94f5927103922b515fd5",
    examples: "3446edde556f657fa4b605d78c4c8cf14582c26431e464db1dbd7ef6ca2af01f",
  },
];

function observations() {
  for (const check of publicChecks) for (const task of check.tasks) {
    const dest = path.join(out, "public-" + task);
    const source = path.join(check.dir, task + ".gamma");
    const contract = path.join(check.dir, "promises.json");
    if (!gate("Public observations " + task, gamma, "observe", source, "--contract", contract, "--out", dest)) {
      annotate(source, 1, "Run gamma observe " + source + " --contract " + contract);
      continue;
    }
    const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
    const table = JSON.parse(readFileSync(path.join(dest, "transitions.json"), "utf8"));
    const ok = report.schema === 1 && report.status === "sampled" && report.file === source &&
      report.inputs.contract === check.contract && report.inputs.examples === check.examples &&
      report.clients.length === 2 && table.length === 2 &&
      report.clients.every((client, i) => client.observations.length === check.events &&
        client.frames === table[i].nodes.length && client.edges === table[i].rows.flat().length);
    results.push({ name: "Public examples and contract " + task, ok });
    if (!ok) annotate(contract, 1, "Contract, examples or client coverage changed");
  }
}

function sharedComposition() {
  for (const pair of pairs) {
    const dest = path.join(out, "pair-" + pair.name);
    const model = path.join(pair.dir, "pair.json");
    const checks = ["Ownership", "Enabled", "Completes", ...pair.invariants, ...histories(pair)];
    if (!gate("Combined " + pair.name, gamma, "compose", path.join(pair.dir, pair.caller + ".gamma"),
        "--model", model, "--writer", path.join(pair.dir, pair.worker + ".gamma"), "--out", dest,
        ...(pair.independent ? ["--independent"] : []),
        ...checks.flatMap(key => ["--require", key]))) {
      annotate(model, 1, "Combined check failed. Inspect pair-" + pair.name + "/report.json");
      continue;
    }
    const evidence = pairEvidence(pair, dest, publicChecks.find(c => c.dir === pair.dir));
    results.push(evidence);
    if (!evidence.ok) annotate(model, 1, "Changed recipient, input, policy or missing replay");
  }
  const dir = path.join(out, "pair-controls");
  if (!gate("Composition controls", process.execPath, "04-bench/pair-controls.mjs", "--out", dir)) return;
  const { ok, results: cases } = JSON.parse(readFileSync(path.join(dir, "report.json"), "utf8"));
  for (const [key, [status, message]] of Object.entries(controls)) {
    const matches = cases.filter(row => row.name === key);
    const valid = ok && matches.length === 1 && matches[0].status === status && matches[0].message.includes(message) &&
      (!["counterexample", "sample-mismatch"].includes(status) || matches[0].steps > 0) &&
      (!["stale-update", "batch-as-key"].includes(key) ||
        (matches[0].sharedStates > 0 && matches[0].steps === matches[0].replayed));
    results.push({ name: "Control " + key + " (" + message + ")", ok: valid });
    if (!valid) annotate("04-bench/pair-controls.mjs", 1, "Missing failure for " + key);
  }
}

function archivedControl(dest, report) {
  const read = name => readFileSync(path.join(dest, name), "utf8");
  return controlArchive(report, read("Control.dot"), read("tlc.log"));
}

function controlMutations() {
  const test = "verify::coverage::tests::mutate_exported_relation";
  const p = spawnSync("cargo", ["test", "--locked", "--manifest-path", "compiler/Cargo.toml", test,
    "--", "--ignored", "--exact", "--nocapture"], { encoding: "utf8" });
  const log = p.stdout + p.stderr;
  writeFileSync(path.join(out, "control-mutations.log"), log);
  const ok = p.status === 0 && log.includes("test result: ok. 1 passed;") &&
    (log.match(/no Step_Open_API_a__Ok successor/g) ?? []).length === 2 &&
    ["no Defer_Open_Go successor", "no Step_Open_Deadline successor", "no ClockAdvancePastSafe successor",
      "single-history loss: policy loses", "changed attachment: no matching ordinary choice",
      "changed stutter: policy changes whether fair step", "separate alternatives: policy changes weak fairness",
      "initial control state differs", "timer generation differs", "outbox differs", "resource presence differs",
      "dropped answer: missing input API.a::Ok.accepted=true", "changed answer: event history differs", "wrong label: trace observation differs", "missing field: observed Boolean fields",
      "destination differs", "missing branch Step_Open_API_a__Ok_1", "changed public result: saved enum", "source invariant Inv_public_ready does not hold", "source invariant Inv_twice does not hold", "event history differs from source after Step_Open_Stop",
      "event history differs from source after Step_Review_Go", "does not hold at the end", "supposedly unreachable",
      "promotion:", "target:", "startup only:", "source progress Live_finishes admits a fair violation",
      "old fairness:", "lost generation:", "old date:", "coupled expiry:", "cutoff differs",
      "no Step_Open_API_a__Expired successor", "source progress Live_deadline admits a fair violation",
      "cancelled stream:", "hidden cancellation:", "missing analysis:", "source progress Live_answer admits a fair violation", "retry generation differs"
    ].every(message => log.includes(message));
  if (!ok) console.error(log);
  results.push({ name: "Input and transition checks on changed exports", ok });
}

function verifyPolicy({ name, file, required, rules, fair }, policy) {
  const dest = path.join(out, "policy-" + name);
  const named = [...required, ...policy.required];
  const ok = gate("Owner policy " + name, gamma, "verify", file, "--policy", policy.file, "--out", dest,
    ...requireSends(name), ...windowOptions(policy), ...[...named, ...Object.keys(policy.paths), ...examples(policy)].flatMap(key => ["--require", key]));
  const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
  if (!ok) {
    for (const d of report.diagnostics) annotate(d.file, d.line, d.code + " " + d.message);
    return;
  }
  const archived = createHash("sha256").update(readFileSync(path.join(dest, "owner.policy"))).digest("hex");
  const valid = modelCoverage({ name, file, required: named, rules, fair }, report).ok &&
    policyCoverage(policy, report, archived) && committedExamples(policy, report) && archivedControl(dest, report);
  results.push({ name: "Owner evidence " + name, ok: valid, owner: name, states: report.distinctStates,
    checks: policy.required.length, paths: Object.keys(policy.paths).length, windows: report.requestWindows });
  if (!valid) annotate(policy.file, 1, "Changed external contract, missing claim or unconfirmed witness");
}

function verifyPolicyGraphs() {
  const entry = { name: "Preserve program choices under owner policies", ok: false };
  try {
    const projections = comparePolicies(out);
    // Require agreement with the independent, hand-reviewed projections.
    for (const { program, ...counts } of projections) {
      const pathToReport = path.join(out, "policy-" + program, "report.json");
      const { policyPreservation: check } = JSON.parse(readFileSync(pathToReport, "utf8"));
      if (check?.status !== "preserved" || Object.entries(counts).some(([key, n]) => check[key] !== n)) {
        throw new Error("CLI policy comparison disagrees for " + program);
      }
    }
    writeFileSync(path.join(out, "policy-graphs.json"), JSON.stringify(projections, null, 2) + "\n");
    Object.assign(entry, { projections, ok: true });
  } catch (error) {
    annotate("scripts/policy-graphs.mjs", 1, "Check the ordinary and policy graphs. " + String(error).slice(0, 700));
  }
  results.push(entry);
}

function checkSnapshot(file, compiled) {
  const ok = readFileSync(file).equals(readFileSync(compiled));
  results.push({ name: file, ok });
  if (!ok) annotate(file, 1, "Generated file differs. Run the workspace build:gamma and tla:gamma scripts.");
}

function verify({ name, binding, file, required, rules, fair }) {
  const dest = path.join(out, name);
  const ok = gate("Bounded model " + name, gamma, "verify", file, "--out", dest,
    ...requireSends(name), ...required.flatMap(key => ["--require", key]));
  if (!ok) {
    const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
    for (const d of report.diagnostics) annotate(file, d.line, d.code + " " + d.message);
    return;
  }
  const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
  const evidence = modelCoverage({ name, file, required, rules, fair }, report);
  evidence.ok &&= archivedControl(dest, report);
  results.push(evidence);
  if (!evidence.ok) annotate(file, 1, "Missing or inconsistent evidence in " + name + "/report.json");
  if (!binding) return;
  const current = path.join(path.dirname(file), "src/generated");
  const built = path.join(dest, binding);
  if (gate("Build " + binding, gamma, "build", file, built)) {
    checkSnapshot(path.join(current, binding), built);
  }
  for (const extension of [".cfg", ".tla"]) {
    checkSnapshot(path.join(current, "tla", name + extension), path.join(dest, name + extension));
  }
}

// The historical fixture and its only import are shared with the experiment.
// Pin their released bytes so a changed dependency cannot silently appear on
// both sides of a compatibility comparison in a shallow CI checkout.
function compatibility() {
  const base = "04-bench/exp4-payments/";
  const previous = base + "payout.gamma", candidate = base + "payout-v2.gamma";
  const release = "2d1479ea7eae37e36ae96ab4642d4f1085cbfbe9";
  const expected = {
    "payout.gamma": "8a11174f5fb42238b58600251d36645ef8c9e50b48452a7cef187f8286dafb03",
    "protocol.gamma": "211fb80060ed833ce4ab6ce087f92a50cef8e17b21fc8129e939d1856bda96cf",
  };
  const hashes = {};
  for (const [file, hash] of Object.entries(expected)) {
    const actual = createHash("sha256").update(readFileSync(base + file)).digest("hex");
    hashes[file] = actual;
    results.push({ name: "Released input " + file, ok: actual === hash });
    if (actual !== hash) annotate(base + file, 1, "Fixture differs from release " + release);
  }
  const run = spawnSync(gamma, ["compat", previous, candidate, "--json"], { encoding: "utf8" });
  if (run.error) throw run.error;
  const report = JSON.parse(run.stdout);
  const ok = run.status === 0 && report.status === "compatible" && report.diagnostics.length === 0;
  writeFileSync(path.join(out, "compatibility.json"), JSON.stringify({ release, expected, hashes, report }, null, 2) + "\n");
  results.push({ name: "Payout release compatibility", ok });
  for (const d of report.diagnostics) annotate(d.file, d.line, d.code + " " + d.message);
}

// A proof of a smaller input domain or a different calculation cannot
// replace an approved statement. Changes to the rule need an explicit review.
function calculations() {
  const dest = path.join(out, "proofs");
  const app = "04-bench/exp4-payments/";
  const approved = "b44969e94a6f869eca88b6c95ce176b17ec9f17ebebdf7b3746b15a15ca8737e";
  if (!gate("Lean payment proofs and bank orders", process.execPath, app + "verify-proof.ts", "--out", dest)) {
    annotate(app + "proof/Rule.lean.in", 1, "Payment verification failed. Replay with npm --workspace gamma-exp4-payments run verify:proof");
    return;
  }
  const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
  const rule = app + "proof/Rule.lean.in";
  const approvedRule = report.ruleHash === approved &&
    createHash("sha256").update(readFileSync(rule)).digest("hex") === approved;
  results.push({ name: "Approved payment rule", ok: approvedRule });
  if (!approvedRule) annotate(rule, 1, "The payment rule differs from the independently required rule.");
  const required = {
    original: "payment_preserved", upgrade: "payment_preserved", "plus-zero": "payment_preserved",
    "off-sample": "off_sample", overflow: "unsafe_intermediate", "wrong-call": "payment_preserved",
  };
  const requiredSites = {
    "Approvals.check.order": 2, "Bank.post.order": 1, "Bank.lookup.order": 2, "Ledger.record.item.payment": 2,
  };
  const audited = (entry, theorem, file) => entry?.theorem === theorem && entry.axioms.length > 0 &&
    entry.axioms.every(a => ["propext", "Classical.choice", "Quot.sound"].includes(a)) &&
    entry.proofHash === createHash("sha256").update(readFileSync(file)).digest("hex");
  for (const [name, theorem] of Object.entries(required)) {
    const found = report.results.filter(e => e.name === name);
    const e = found[0], obs = e?.observation;
    const witnesses = name === "off-sample" ? obs?.gross === 20000 && obs.expected === 200 && obs.actual === 201
        && !!obs.identicalTable :
      name === "overflow" ? obs?.gross === 1e12 && obs.mathematicalNet === 990000000000 && obs.rejectedBeforeAdmission === true :
      name === "wrong-call" ? obs?.orders === 1 && obs.rejectedBeforePost === true &&
        obs.rejectedBeforeQueue === true && obs.adapterControl === true &&
        e.projection === report.results.find(r => r.name === "upgrade")?.projection :
      obs?.orders === 16 && obs.rejectedBeforePost === false;
    const ok = report.ok === true && found.length === 1 && witnesses &&
      audited(e, theorem, path.join(dest, name, "Payment.lean"));
    results.push({ name: "Lean " + name + " (" + theorem + ")", ok });
    if (!ok) annotate(app + "verify-proof.ts", 1, "Missing required proof or observation for " + name);
    if (!["original", "upgrade", "wrong-call"].includes(name)) continue;
    for (const [key, count] of Object.entries(requiredSites)) {
      const args = e?.argumentsChecked?.filter(item => item.argument === key) ?? [];
      const item = args[0];
      const claim = name === "wrong-call" && key === "Bank.post.order" ? "wrong_argument" : "payment_preserved";
      const covered = args.length === 1 && item.sourceHash === e.sourceHash &&
        item.edges.length === count && item.edges.every(edge => edge.from > 0 && edge.send > 0) &&
        audited(item, claim, path.join(dest, name, key, "Payment.lean"));
      results.push({ name: "Lean " + name + " " + key + " (" + claim + ")", ok: covered });
      if (!covered) annotate(app + "verify-proof.ts", 1, "Missing argument proof for " + name + " " + key);
    }
  }
}

// Keep required witnesses outside the generator. A passing report for a
// subset of the controls cannot replace the complete composition check.
function composition() {
  const dest = path.join(out, "payments");
  const required = {
    "replay-A": "replayed", "replay-B": "replayed", "reverse-queue": "rejected-at-flush",
    reference: "bounded", "preserve-amount": "bounded", "forget-head": "Ownership",
    "wrong-net": "Arguments", "skip-posting": "Reply", "expose-posted": "Views",
    "wrong-wait": "UpgradePreserves", "absent-ack": "Admits", "no-verifier": "Reply",
    "no-progress-assumption": "Completes",
  };
  if (!gate("Combined payout and Writer", process.execPath, "04-bench/exp4-payments/verify-composition.ts",
      "--out", dest)) return;
  const report = JSON.parse(readFileSync(path.join(dest, "report.json"), "utf8"));
  for (const [control, claim] of Object.entries(required)) {
    const evidence = report.results.find(entry => entry.control === control);
    const ok = report.ok === true && evidence?.ok === true && evidence?.actual === claim && evidence.states > 0 &&
      (claim === "bounded" || (claim === "replayed" && evidence.commits === 12) ||
       (claim === "rejected-at-flush" && evidence.trace.length > 0 && evidence.commits === 12) ||
       (evidence.trace.length > 0 &&
        report.properties.includes((claim === "Completes" ? "PROPERTY " : "INVARIANT ") + claim)));
    results.push({ name: "Payments " + control + " (" + claim + ")", ok, states: evidence?.states });
    if (!ok) annotate("04-bench/exp4-payments/verify-composition.ts", 1,
      "Missing required evidence for " + control + " (" + claim + ")");
  }
}

async function outcomeChecks() {
  const app = "04-bench/exp8-outcomes/";
  const dest = path.join(out, "outcomes");
  mkdirSync(dest);
  const tests = ["audit", "recipient", "boundary"].map(name => app + name + ".test.mjs");
  const passed = [
    gate("Business audit, concurrent deliveries and checked recovery", process.execPath, "--test", ...tests),
    gate("Payout and Pi command policies", process.execPath, app + "decisions.mjs", path.join(dest, "decisions")),
    gate("TLC on submitted values and recipient commits", process.execPath, app + "model.mjs", path.join(dest, "model")),
    gate("Payout and Pi recipient histories", process.execPath, app + "histories.mjs", path.join(dest, "histories")),
    gate("Lean payment history and receipt comparisons", process.execPath, app + "prove.mjs", path.join(dest, "proof")),
  ];
  const entry = { name: "Observable business outcomes", ok: false };
  if (passed.every(Boolean)) {
    try {
      // A changed example may stop a mutation from applying. Keep
      // that failure local so unrelated checks still run and report.
      const { outcomeEvidence } = await import("./outcome-evidence.mjs");
      const { outcomeControls } = await import("./outcome-controls.mjs");
      const checked = outcomeEvidence(dest);
      const rejectedArchives = outcomeControls(dest);
      const auditedHistories = verifyCapturedHistories(path.join(dest, "histories"), path.join(dest, "cli"));
      Object.assign(entry, checked, { rejectedArchives, auditedHistories, ok: true });
    } catch (error) {
      annotate("scripts/outcome-evidence.mjs", 1, "Review outcome evidence. " + String(error).slice(0, 700));
    }
  }
  results.push(entry);
}

function workerChecks() {
  const folder = "04-bench/exp7-pi/driver/model/";
  for (const [name, file, target, audit] of [
    ["Shared worker models and SQLite replay", "check.mjs", "worker", workerEvidence],
    ["Lean wake selector and SQLite witnesses", "prove.mjs", "wake", scheduleEvidence],
  ]) {
    const dest = path.join(out, target);
    if (!gate(name, process.execPath, folder + file, dest)) continue;
    const entry = { name: "Evidence for " + target, ok: false };
    try {
      Object.assign(entry, audit(dest), { ok: true });
    } catch (error) {
      annotate("scripts/worker-evidence.mjs", 1, target + " evidence incomplete or inconsistent. " + String(error).slice(0, 700));
    }
    results.push(entry);
  }
}

const checks = {
  async models() {
    coreChecks(gate,gamma,out);
    gate("TLC temporal controls", process.execPath, "04-bench/exp7-pi/driver/model/tiny.mjs",
      path.join(out, "temporal-controls.json"));
    compatibility();
    observations();
    calculations();
    const proofs = path.join(out, "requests");
    if (gate("Lean request predicates", process.execPath, "04-bench/request-proofs/verify.mjs", "--out", proofs)) {
      const evidence = requestEvidence(proofs);
      results.push(evidence);
      if (!evidence.ok) annotate("04-bench/request-proofs/claims.mjs", 1, "Review request theorems or missing evidence");
    }
    controlMutations();
    gate("Decision lowering checked against the original source", process.execPath, "--test",
      "04-bench/automatic/decision-translation.test.mjs", "04-bench/automatic/emission.test.mjs",
      "04-bench/automatic/guard-source.test.mjs",
      "04-bench/automatic/assignment-source.test.mjs", "04-bench/automatic/source-assignment-safety.test.mjs", "04-bench/automatic/task-assignments.test.mjs",
      "04-bench/automatic/view-source.test.mjs", "04-bench/automatic/guard-prefix-safety.test.mjs", "04-bench/automatic/guard-calculations.test.mjs",
      "04-bench/automatic/receipt-study/view-certificates.test.mjs",
      "04-bench/automatic/assignment-admission.test.mjs", "04-bench/automatic/assignment-local-reply.test.mjs",
      "04-bench/automatic/local-reply-source.test.mjs", "04-bench/automatic/assignment-words.test.mjs");
    gate("Compare source choices and invert every projected exit", process.execPath,
      "04-bench/automatic/guard-source-audit.mjs","--mutate","--complete",
      "04-bench/exp1-scheduler/scheduler.gamma",
      "04-bench/exp2-payout/payout.gamma",
      "04-bench/exp4-payments/writer.gamma",
      "04-bench/auto-holdout/dispatch/dispatch.gamma",
      "04-bench/depot/packet/baseline.gamma",
      "04-bench/exp15-counter/original.gamma");
    const ordered = "verify::coverage::tests::ordered_mutants::equal_routes_still_need_every_position_and_ordered_fairness";
    const checks = spawnSync("cargo", ["test", "--locked", "--manifest-path", "compiler/Cargo.toml", ordered,
      "--", "--ignored", "--exact", "--nocapture"], { encoding:"utf8" });
    const log = checks.stdout + checks.stderr;
    writeFileSync(path.join(out, "ordered-mutations.log"), log);
    const orderedOk = checks.status===0 && log.includes("test result: ok. 1 passed;");
    if (!orderedOk) console.error(log);
    results.push({name:"Ordered write position and fairness mutations",ok:orderedOk});
    for (const program of programs) verify(program);
    for (const [name, policy] of Object.entries(policies)) {
      verifyPolicy(programs.find(p => p.name === name), policy);
    }
    verifyPolicyGraphs();
    gate("Lean payment paths, counters, weak fairness and retention", process.execPath,
      "04-bench/counter-proofs/verify.mjs", path.join(out, "PayoutFlow"),
      path.join(out, "policy-PayoutFlow"), path.join(out, "counter-proof"));
    composition();
    sharedComposition();
    results.push(...verifyOutcomes(path.join(out, "verified-outcomes"), annotate));
    await outcomeChecks();
    workerChecks();
    gate("TypeScript", "npm", "run", "check:ts");
    gate("Static and runtime tests", "npm", "test");
    gate("Applications built from the guides", process.execPath, "04-bench/exp6-first-use/verify.mjs", path.join(out, "first-use"));
  },

  applications() {
    gate("Z3 for scalar equivalence", "z3", "--version");
    process.env.GAMMA_REFINE_EVIDENCE = path.resolve(out, "fee-equivalence");
    gate("Fresh decisions, scalar rewrites and saved payloads", process.execPath, "--test",
      "scripts/refine.test.mjs", "scripts/refine-migration.test.mjs", "scripts/refine-normalization.test.mjs",
      "scripts/refine-reactions.test.mjs", "04-bench/automatic/release-aliases.test.mjs", "04-bench/automatic/refine-launch.test.mjs", "04-bench/automatic/refine-total-guards.test.mjs", "04-bench/automatic/refine-nested.test.mjs", "04-bench/automatic/refine-requests.test.mjs", "04-bench/automatic/refine-alarm.test.mjs", "04-bench/automatic/refine-commits.test.mjs", "04-bench/automatic/refine-alias-choices.test.mjs", "04-bench/automatic/refine-structured.test.mjs", "04-bench/automatic/helper-arguments.test.mjs", "04-bench/automatic/refine-cases.test.mjs",
      "04-bench/automatic/refine-bounds.test.mjs", "04-bench/automatic/refine-first-errors.test.mjs",
      "04-bench/automatic/refine-decisions.test.mjs");
    gate("Runtime guard comparisons and earlier input revisions", process.execPath, "--test",
      "04-bench/automatic/enforced.test.mjs", "04-bench/automatic/revisit.test.mjs",
      "04-bench/automatic/inverse.test.mjs", "04-bench/automatic/caller-values.test.mjs");
    gate("Earlier checks on new requests and replies", process.execPath, "--test",
      "04-bench/automatic/prior-requests.test.mjs","04-bench/automatic/prior-queue.test.mjs",
      "04-bench/automatic/prior-replies.test.mjs");
    gate("Retained command and reply admission", process.execPath, "--test", "04-bench/automatic/upgrade-guards/admission.test.mjs",
      "04-bench/automatic/refused-replies.test.mjs", "04-bench/automatic/upgrade-guards/own.test.mjs", "04-bench/automatic/upgrade-guards/provenance.test.mjs", "04-bench/automatic/upgrade-guards/issued-matrix.test.mjs",
      "04-bench/automatic/upgrade-guards/caller.test.mjs", "04-bench/automatic/upgrade-guards/records.test.mjs", "04-bench/automatic/upgrade-guards/queue.test.mjs", "04-bench/automatic/upgrade-guards/queue-proof.test.mjs", "04-bench/automatic/upgrade-guards/writer.test.mjs", "04-bench/automatic/upgrade-guards/history.test.mjs", "04-bench/automatic/upgrade-guards/joins.test.mjs");
    gate("Saved instance comparisons", process.execPath, "--test", "04-bench/automatic/public-result.test.mjs", "04-bench/automatic/upgrade.test.mjs", "04-bench/automatic/validator-upgrade.test.mjs",
      "04-bench/automatic/ignored-upgrade.test.mjs", "04-bench/automatic/upgrade-matrix.test.mjs",
      "04-bench/automatic/validator-evidence.test.mjs", "04-bench/automatic/validator-history.test.mjs");
    gate("Independent application traces", process.execPath, "--test", "04-bench/auto-holdout/replay.test.mjs",
      "04-bench/auto-holdout/checklist.test.mjs", "04-bench/automatic/booleans.test.mjs",
      "04-bench/automatic/joint-replies.test.mjs", "04-bench/automatic/saved-replies.test.mjs", "04-bench/automatic/direct-replies.test.mjs");
    if (gate("Pickup and subtitle histories", process.execPath, "04-bench/auto-holdout/field/run.mjs", "prepare",
      path.join(out, "field"))) {
      gate("Pickup and subtitle equivalence", process.execPath, "04-bench/auto-holdout/field/refine.mjs",
        path.join(out, "field"));
    }
    gate("Historical review inputs and score controls", process.execPath, "--test",
      "04-bench/auto-holdout/history.test.mjs");
    gate("Locker lookup during a delayed opening", process.execPath, "--test", "04-bench/auto-holdout/field/pickup/keyed.test.mjs");
    gate("Direct and recovered cue comparisons", process.execPath, "--test", "04-bench/auto-holdout/radio/reply-guards.test.mjs");
    gate("Radio cue limits across the input ranges", process.execPath, "04-bench/automatic/request-limit-radio.mjs");
    gate("Radio programming and console observations", process.execPath, "04-bench/auto-holdout/radio/exercise.mjs");
    gate("Radio refactor equivalence", process.execPath, "04-bench/auto-holdout/radio/refine.mjs", path.join(out, "radio"));
    const pocket = path.join(out,"pocket");
    if (gate("Photo sizing, cancellation and worker replacement", process.execPath,
      "04-bench/auto-holdout/pocket/trial.mjs", "--freeze", pocket)) {
      gate("Photo export refactor equivalence", process.execPath, "04-bench/auto-holdout/pocket/refine.mjs", pocket);
    }
    const desk = path.join(out,"print-desk");
    if (gate("Generate print desk releases", process.execPath, "04-bench/auto-holdout/dispatch/releases.mjs", desk)) {
      gate("Independent print desk histories", process.execPath, "04-bench/auto-holdout/dispatch/exercise.mjs", desk);
      gate("Print desk clocks on the SQLite runner", process.execPath, "04-bench/auto-holdout/dispatch/clock-oracle.mjs", desk);
      gate("Print desk refactor equivalence", process.execPath, "04-bench/auto-holdout/dispatch/refine.mjs", desk);
    }
    gate("Independent depot handoffs", process.execPath, "04-bench/auto-holdout/supply/score.mjs");
    gate("Depot refactor equivalence", process.execPath, "04-bench/auto-holdout/supply/refine.mjs", path.join(out, "depot"));
    gate("All inputs of a nested optional result", process.execPath, "04-bench/automatic/refine-structured-matrix.mjs");
    gate("Order and equality in total guards", process.execPath, "04-bench/automatic/refine-guard-matrix.mjs");
    gate("Print desk observations", process.execPath, "04-bench/auto-holdout/measure/oracle.mjs");
    gate("Warehouse and conference observations", process.execPath, "04-bench/auto-holdout/fresh/run.mjs", "check");
    const seven = path.join(out, "seven");
    if (gate("Seven original examples in SQLite", process.execPath, "04-bench/automatic/original-controls.mjs", seven))
      gate("Short answers from source alone", process.execPath, "04-bench/automatic/original-review.mjs", "single", seven);

    gate("Wildlife camera against independent field observations", process.execPath, "04-bench/wildlife/run.mjs", "test");

    gate("Fresh depot decisions in both directions", process.execPath, "04-bench/depot/compare.mjs");
    gate("Depot guard labels against the original conditions", process.execPath, "04-bench/depot/labels.mjs");
    gate("Depot cycle counts, voting and register observations", process.execPath, "04-bench/depot/replay.mjs");
    gate("Paired census, confirmations and independent atlas rows", process.execPath, "04-bench/field-trial/replay.mjs");
    gate("Cue meter against PCM samples, restart and adapter fault", process.execPath, "04-bench/exp10-cue-meter/trial.mjs", "test");
    gate("Choir orders, pickup changes and interrupted delivery", process.execPath, "--test",
      "04-bench/exp15-counter/counter.test.mjs");
    gate("Blind readings of the choir print counter", process.execPath, "04-bench/exp15-counter/reading.mjs",
      "score", "04-bench/exp15-counter/readers-afc257f3.json");
    gate("Print workshop, all legal counts and table assignments", process.execPath, "--test",
      "04-bench/exp14-split/workshop.test.mjs");
    gate("Radio mix desk against ranked fades and revision histories", process.execPath, "--test",
      "04-bench/exp13-radio/radio.test.mjs");
    gate("Blind readings of the radio mix desk", process.execPath, "04-bench/exp13-radio/reading.mjs",
      "score", "04-bench/exp13-radio/readers-cc3fc0df.json");
    gate("Solver answers for calculated labels and caller branches", process.execPath,
      "04-bench/automatic/event-rules-audit.mjs", "04-bench/exp13-radio/original.gamma",
      "04-bench/exp14-split/workshop.gamma", "04-bench/exp15-counter/original.gamma");
    gate("Repeat readings of the radio mix desk", process.execPath, "04-bench/exp13-radio/reading.mjs",
      "score", "04-bench/exp13-radio/readers-afc257f3.json");
    gate("City bike reservations, interrupted handoffs and fleet balances", process.execPath,
      "04-bench/exp12-transfer/trial.mjs", "test");
    gate("City bike scans on either side of the alarm", process.execPath, "--test",
      "04-bench/exp12-transfer/caller.test.mjs");
    gate("City bike inspection branches and committed reads", process.execPath, "--test",
      "04-bench/exp12-transfer/reply.test.mjs");
    gate("City bike rewrites in both directions", process.execPath, "--test",
      "04-bench/exp12-transfer/refine.test.mjs");
    gate("Blind readings of the bike crew rules", process.execPath, "04-bench/exp12-transfer/reading.mjs",
      "score", "04-bench/exp12-transfer/readers-7e6d9f4.json");
    gate("Playlist bookings, late corrections and lost replies", "env", "GAMMA="+path.resolve(gamma),
      process.execPath, "04-bench/exp11-encore/trial.mjs", "test");
    gate("Radio poll rewrites and changed station decisions", process.execPath, "--test",
      "04-bench/exp11-encore/refine.test.mjs");
    gate("Blind readings of the radio poll", process.execPath, "04-bench/exp11-encore/reading.mjs",
      "score", "04-bench/exp11-encore/readers-7652e42.json");
    gate("Radio short reports after the alarm and receipt changes", process.execPath,
      "04-bench/exp11-encore/reading.mjs", "score", "04-bench/exp11-encore/readers-dee0938.json");
    gate("Fresh cue decisions across both directions of all edits", process.execPath, "--test", "04-bench/exp10-cue-meter/refine.test.mjs");
    gate("Frozen cue meter reviews", process.execPath, "04-bench/exp10-cue-meter/reports.mjs", "score",
      "04-bench/exp10-cue-meter/reports-7f79334.json");
    gate("Cue meter follow-up after the queue proof", process.execPath, "04-bench/exp10-cue-meter/reports.mjs", "score",
      "04-bench/exp10-cue-meter/reports-ef08665.json");
    gate("Equipment recalls across yard moves and worker death", process.execPath, "04-bench/exp9-field-recalls/run.mjs");
    gate("Blind readings of equipment recalls", process.execPath, "04-bench/exp9-field-recalls/reading.mjs",
      "score", "04-bench/exp9-field-recalls/readers-b61e3e2.json");
    gate("Reading equipment recalls after the queue checks", process.execPath, "04-bench/exp9-field-recalls/reading.mjs",
      "score", "04-bench/exp9-field-recalls/readers-adfbc78.json");
    gate("Reading the ticket displayed after recall", process.execPath, "04-bench/exp9-field-recalls/reading.mjs",
      "score", "04-bench/exp9-field-recalls/readers-7652e42.json");
    gate("Oral history gallery, consent and host observations", process.execPath, "04-bench/gallery/replay.mjs");
    gate("Robot sprint scores, cutoff and a lost reply", process.execPath, "04-bench/sprint/replay.mjs");
    gate("Paint shop board, meter calls and input disposition", process.execPath, "04-bench/tint/run.mjs", ".");
    gate("Radio sign-off and playout histories", process.execPath, "04-bench/aircheck/replay.mjs");
    gate("Replacing a cue or reading the wrong one", process.execPath, "04-bench/aircheck/host-controls.mjs");
    gate("Museum loans and host control", process.execPath, "04-bench/auto-holdout/museum/run.mjs", "check");
    gate("First and previous matching caller amounts", process.execPath, "--test",
      "04-bench/automatic/caller-amount-proof.test.mjs", "04-bench/automatic/caller-amounts.test.mjs",
      "04-bench/automatic/caller-amount-review.test.mjs");
    gate("Warehouse and conference proofs and differences", process.execPath, "--test",
      "04-bench/auto-holdout/fresh/regressions.test.mjs");
    gate("View preservation under a state split or hidden terminal edit", process.execPath, "--test",
      "04-bench/automatic/view-split/replay.test.mjs", "04-bench/automatic/view-split/machines.test.mjs",
      "04-bench/automatic/view-split/displays.test.mjs", "04-bench/automatic/view-split/display-review.test.mjs");
    gate("Pending fields and cancelled history", process.execPath, "04-bench/automatic/order-request-matrix.mjs");
    gate("Lean proof of ordered attempt retirement", process.execPath, "04-bench/parallel-replies/lean/audit.mjs");
    gate("Ordered automatic writes and service assumptions", process.execPath, "--test",
      "04-bench/parallel-replies/ordered-automatic.test.mjs", "04-bench/parallel-replies/ordered-fairness.test.mjs");
    gate("Two replies in either order", process.execPath, "--test", "04-bench/parallel-replies/replies.test.mjs", "04-bench/parallel-replies/batch-control.test.mjs", "04-bench/parallel-replies/origins.test.mjs", "04-bench/parallel-replies/batch-origins.test.mjs", "04-bench/parallel-replies/batch-attempts.test.mjs", "04-bench/parallel-replies/batch-idle.test.mjs", "04-bench/automatic/order-replies.test.mjs", "04-bench/automatic/order-requests.test.mjs");
    gate("Request fields and their own answers", process.execPath, "--test",
      "04-bench/automatic/answer-recovery.test.mjs", "04-bench/automatic/answer-timer.test.mjs", "04-bench/automatic/answer-fields.test.mjs", "04-bench/automatic/answer-oracle.test.mjs");
    gate("Grouped requests with and without explicit guards", process.execPath, "04-bench/automatic/request-audit.mjs");
    gate("Independent checks of fields after a reply", process.execPath, "04-bench/automatic/exchange-audit.mjs");
    gate("One reply in both releases", process.execPath, "--test",
      "04-bench/automatic/night-plan/paired-answer.test.mjs", "04-bench/automatic/paired-reversal.test.mjs",
      "04-bench/automatic/receipt-study/release-flags.test.mjs", "04-bench/automatic/paired-path.test.mjs");
    gate("Telescope scheduling and process exits", process.execPath, "--test", "04-bench/automatic/night-plan/compare.test.mjs", "04-bench/automatic/night-plan/oracle.test.mjs",
      "04-bench/automatic/night-plan/review.test.mjs");
    gate("Cold store recipient histories and interrupted pickups", process.execPath, "--test",
      "04-bench/automatic/cold-store/key/cold-store.test.mjs", "04-bench/automatic/cold-store/key/relations.test.mjs",
      "04-bench/automatic/cold-store/key/comparisons.test.mjs");
    gate("Build farm requests and controller records", process.execPath, "--test",
      "04-bench/automatic/worker-pool/key/worker-pool.test.mjs",
      "04-bench/automatic/worker-pool/key/inference.test.mjs",
      "04-bench/automatic/worker-pool/key/brief.test.mjs");
    gate("Single-file reports for changed crate orders", process.execPath, "04-bench/automatic/cold-store/key/corrections.mjs");
    gate("Corrections during a live receipt lookup", process.execPath, "--test",
      "04-bench/automatic/receipt-study/intervening/kiln.test.mjs",
      "04-bench/automatic/receipt-study/intervening/proof.test.mjs",
      "04-bench/automatic/receipt-study/intervening/review.test.mjs",
      "04-bench/automatic/receipt-study/intervening/search.test.mjs");
    gate("Single receipt edits on direct and recovered paths", process.execPath, "--test",
      "04-bench/automatic/receipt-study/asymmetry.test.mjs", "04-bench/automatic/receipt-study/implication.test.mjs",
      "04-bench/automatic/receipt-study/views.test.mjs", "04-bench/automatic/receipt-study/review-views.test.mjs",
      "04-bench/automatic/receipt-study/view-witness.test.mjs", "04-bench/automatic/receipt-study/text.test.mjs",
      "04-bench/automatic/receipt-study/optional.test.mjs", "04-bench/automatic/receipt-study/three-flags.test.mjs");
    gate("Saved quantities and actual handoffs", process.execPath, "--test", "04-bench/automatic/request-direction.test.mjs");
    delete process.env.GAMMA_REFINE_EVIDENCE;
    gate("Shuttle corrections and depot records", process.execPath, "--test",
      "04-bench/automatic/shuttle/shuttle.test.mjs", "04-bench/automatic/shuttle/correction.test.mjs",
      "04-bench/automatic/shuttle/read-live.test.mjs", "04-bench/automatic/shuttle/review.test.mjs",
      "04-bench/automatic/shuttle/correction-names.test.mjs");
    gate("Credits, debits and reservations", process.execPath, "--test",
      "04-bench/automatic/reply-balances.test.mjs", "04-bench/automatic/reply-balance-review.test.mjs",
      "04-bench/automatic/headsets/ledger.test.mjs", "04-bench/automatic/headsets/handoff.test.mjs",
      "04-bench/automatic/balance-contrast.test.mjs");
    gate("Queued amounts and terminal displays", process.execPath, "--test",
      "04-bench/automatic/terminal-amounts.test.mjs", "04-bench/automatic/terminal-amount-atlas.test.mjs",
      "04-bench/automatic/terminal-amount-review.test.mjs");
    const greenhouse=path.join(out,"greenhouse");
    if (gate("Greenhouse readings across SQLite reopens",process.execPath,"04-bench/greenhouse/run.mjs",greenhouse))
      gate("Greenhouse proof, display and independent meter",process.execPath,"04-bench/greenhouse/check.mjs",greenhouse);
  },

  inference() {
    gate("Shared verification core", process.execPath, "--test", "04-bench/automatic/core-*.test.mjs");
    gate("Two uses of one answer", process.execPath, "--test", "04-bench/automatic/authority-pairs.test.mjs", "04-bench/automatic/crossed-fields.test.mjs",
      "04-bench/automatic/exchange-reply-prefixes.test.mjs", "04-bench/automatic/exchange-routes.test.mjs", "04-bench/automatic/token-writes.test.mjs", "04-bench/automatic/token-pairs.test.mjs", "04-bench/automatic/request-comparisons.test.mjs", "04-bench/automatic/request-conditions.test.mjs", "04-bench/automatic/request-values.test.mjs", "04-bench/automatic/approval-amount.test.mjs", "04-bench/automatic/accepted-input.test.mjs", "04-bench/automatic/exchange-terms.test.mjs", "04-bench/automatic/exchange-variations.test.mjs", "04-bench/automatic/earlier-retries.test.mjs", "04-bench/automatic/after-input.test.mjs", "04-bench/automatic/record-agreement.test.mjs", "04-bench/automatic/request-records.test.mjs", "04-bench/automatic/input-ranges.test.mjs", "04-bench/automatic/launch-intervals.test.mjs", "04-bench/automatic/launch-fields.test.mjs", "04-bench/automatic/record-flow.test.mjs", "04-bench/automatic/exchanges.test.mjs",
      "04-bench/automatic/writer-exchanges.test.mjs", "04-bench/automatic/reply-data.test.mjs", "04-bench/automatic/reply-fields.test.mjs", "04-bench/automatic/lost-replies.test.mjs");
    gate("Stops and simultaneous inputs on SQLite", process.execPath, "--test", "04-bench/automatic/work-exclusion.test.mjs", "04-bench/automatic/event-stops.test.mjs", "04-bench/automatic/deadlock-replay.test.mjs", "04-bench/automatic/deadlock-path.test.mjs", "04-bench/automatic/bound-replay.test.mjs", "04-bench/automatic/reply-outcomes.test.mjs", "04-bench/automatic/orders.test.mjs", "04-bench/automatic/order-followup.test.mjs");
    gate("Executed job comparisons", process.execPath, "--test",
      "04-bench/automatic/ownership-choice.test.mjs", "04-bench/automatic/ownership-source.test.mjs", "04-bench/automatic/ownership-initial-pair.test.mjs", "04-bench/automatic/ownership-dispatch.test.mjs", "04-bench/automatic/ownership-field.test.mjs", "04-bench/automatic/ownership.test.mjs", "04-bench/automatic/ownership-review.test.mjs",
      "04-bench/automatic/release-text.test.mjs", "04-bench/automatic/release-guards.test.mjs", "04-bench/automatic/release-identity.test.mjs", "04-bench/automatic/release-risk.test.mjs", "04-bench/automatic/release-matrix.test.mjs");
    gate("Request bound controls", process.execPath, "--test", "04-bench/automatic/bounds/bounds.test.mjs", "04-bench/automatic/later-batches.test.mjs", "04-bench/automatic/lanes/lanes.test.mjs", "04-bench/automatic/keyed-close.test.mjs", "04-bench/automatic/keyed-matrix.test.mjs", "04-bench/automatic/keyed-import.test.mjs", "04-bench/automatic/handle-movement.test.mjs", "04-bench/automatic/bindings.test.mjs");
    gate("Emitted arithmetic and validation coverage", process.execPath, "04-bench/automatic/evaluation-audit.mjs");
    gate("Inductive facts from checked decisions", process.execPath, "--test", "04-bench/automatic/named-variants.test.mjs", "04-bench/automatic/induction-inputs.test.mjs", "04-bench/automatic/induction.test.mjs", "04-bench/automatic/request-limit-comparison.test.mjs", "04-bench/automatic/request-limits.test.mjs", "04-bench/automatic/reply-totals.test.mjs", "04-bench/automatic/numeric-thresholds.test.mjs", "04-bench/automatic/prerequisites.test.mjs", "04-bench/automatic/evaluation-text.test.mjs", "04-bench/automatic/evaluation-projections.test.mjs", "04-bench/automatic/evaluation-validators.test.mjs", "04-bench/automatic/record-conditions.test.mjs", "04-bench/automatic/evaluation-records.test.mjs", "04-bench/automatic/evaluation-queues.test.mjs", "04-bench/automatic/evaluation-snapshots.test.mjs", "04-bench/automatic/evaluations.test.mjs", "04-bench/automatic/outgoing.test.mjs",
      "04-bench/automatic/variants.test.mjs", "04-bench/automatic/pure-matches.test.mjs",
      "04-bench/automatic/ranking.test.mjs", "04-bench/automatic/absence.test.mjs", "04-bench/automatic/caller-cycles.test.mjs", "04-bench/automatic/caller-relations.test.mjs", "04-bench/automatic/caller-classes.test.mjs", "04-bench/automatic/timer-exits.test.mjs", "04-bench/automatic/caller-strategy-cases.test.mjs", "04-bench/automatic/caller-strategy.test.mjs", "04-bench/automatic/caller-complement.test.mjs", "04-bench/automatic/caller-boundaries.test.mjs", "04-bench/automatic/caller-exits.test.mjs", "04-bench/automatic/live-work.test.mjs", "04-bench/automatic/prefix-clock.test.mjs", "04-bench/automatic/timer-alignment.test.mjs",
      "04-bench/automatic/cutoff-pair.test.mjs",
      "04-bench/automatic/timer-rearm.test.mjs", "04-bench/automatic/timer-paths.test.mjs", "04-bench/automatic/timer-renewal.test.mjs", "04-bench/automatic/reply-windows.test.mjs", "04-bench/automatic/reply-window-review.test.mjs", "04-bench/automatic/text-choice.test.mjs", "04-bench/automatic/round-law.test.mjs", "04-bench/automatic/scale-law.test.mjs", "04-bench/automatic/numeric-updates.test.mjs", "04-bench/automatic/choice-law.test.mjs", "04-bench/automatic/choice-review.test.mjs", "04-bench/automatic/empty-slots.test.mjs", "04-bench/automatic/timer-boundaries.test.mjs", "04-bench/automatic/request-dates.test.mjs", "04-bench/automatic/request-date-review.test.mjs", "04-bench/automatic/retry-clock.test.mjs", "04-bench/automatic/elapsed-counts.test.mjs", "04-bench/automatic/dispatch-windows.test.mjs", "04-bench/automatic/issue-origins.test.mjs", "04-bench/automatic/issue-origins-expiry.test.mjs", "04-bench/automatic/issue-cutoffs.test.mjs",
      "04-bench/automatic/view-admission.test.mjs", "04-bench/automatic/view-guards.test.mjs", "04-bench/automatic/view-safety.test.mjs", "04-bench/automatic/view-replay.test.mjs", "04-bench/automatic/failure-guards.test.mjs", "04-bench/automatic/request-alternatives.test.mjs", "04-bench/automatic/guarded-expressions.test.mjs", "04-bench/automatic/expression-replay.test.mjs", "04-bench/automatic/forced-timer.test.mjs", "04-bench/automatic/blocked-exits.test.mjs", "04-bench/automatic/evaluation-summary.test.mjs", "04-bench/automatic/verify-evaluations.test.mjs", "04-bench/automatic/verify-reached-exits.test.mjs", "04-bench/automatic/source-views.test.mjs", "04-bench/automatic/alias-domains.test.mjs", "04-bench/automatic/integer-admission.test.mjs", "04-bench/automatic/zero-values.test.mjs", "04-bench/automatic/after-handoff.test.mjs", "04-bench/automatic/source-claims.test.mjs", "04-bench/automatic/source-pair.test.mjs");
  },

  reviews() {
    gate("Automatic reviews", process.execPath, "--test", "04-bench/automatic/paired-brief.test.mjs", "04-bench/automatic/brief.test.mjs", "04-bench/automatic/review.test.mjs", "04-bench/automatic/witness-results.test.mjs", "04-bench/automatic/witness-replay/required.test.mjs", "04-bench/automatic/witness-replay/scan-claims.test.mjs", "04-bench/automatic/witness-replay/repeated.test.mjs", "04-bench/automatic/witness-replay/probe.test.mjs", "04-bench/automatic/witness-source.test.mjs", "04-bench/automatic/display-carry.test.mjs", "04-bench/automatic/display-options.test.mjs", "04-bench/automatic/display-fields.test.mjs", "04-bench/automatic/display-replies.test.mjs", "04-bench/automatic/reply-conditions.test.mjs", "04-bench/automatic/remote-peer.test.mjs", "04-bench/automatic/remote-review.test.mjs", "04-bench/automatic/remote-commit-mixed.test.mjs", "04-bench/automatic/remote-commit-passive.test.mjs", "04-bench/automatic/remote-commit.test.mjs", "04-bench/automatic/remote-commit-controls.test.mjs", "04-bench/automatic/remote-mixed.test.mjs", "04-bench/automatic/remote-fifo-exclusions.test.mjs", "04-bench/automatic/remote-restart.test.mjs", "04-bench/automatic/remote-admission.test.mjs", "04-bench/automatic/remote-prefix.test.mjs", "04-bench/automatic/remote-fold.test.mjs", "04-bench/automatic/remote-fifo.test.mjs", "04-bench/automatic/remote-fifo-controls.test.mjs", "04-bench/automatic/remote-clock-updates.test.mjs", "04-bench/automatic/remote-clock-branches.test.mjs", "04-bench/automatic/remote-same-clock.test.mjs", "04-bench/automatic/remote-pending.test.mjs", "04-bench/automatic/remote-witnesses.test.mjs", "04-bench/automatic/remote-rules.test.mjs", "04-bench/automatic/reply-assignments.test.mjs", "04-bench/automatic/reply-local-reads.test.mjs", "04-bench/automatic/reply-local-run.test.mjs", "04-bench/automatic/reply-local-control.test.mjs", "04-bench/automatic/reply-tickets.test.mjs", "04-bench/automatic/reply-task-reads.test.mjs", "04-bench/automatic/reply-helpers.test.mjs", "04-bench/automatic/reply-variants.test.mjs", "04-bench/automatic/reply-committed-read.test.mjs", "04-bench/automatic/reply-fold.test.mjs", "04-bench/automatic/reply-coverage.test.mjs", "04-bench/automatic/reply-inventory.test.mjs", "04-bench/automatic/reply-table.test.mjs", "04-bench/automatic/reply-fifo.test.mjs", "04-bench/automatic/reply-table-local.test.mjs", "04-bench/automatic/reply-terminal-values.test.mjs", "04-bench/automatic/reply-text-value.test.mjs", "04-bench/automatic/reply-regions.test.mjs", "04-bench/automatic/decision-coverage.test.mjs", "04-bench/automatic/invariant-replay.test.mjs", "04-bench/automatic/declared.test.mjs", "04-bench/automatic/permits.test.mjs",
      "04-bench/auto-holdout/readable.test.mjs", "04-bench/automatic/ticket-lookups.test.mjs", "04-bench/automatic/repeated-caller.test.mjs",
      "04-bench/automatic/read-influence.test.mjs", "04-bench/automatic/restart-reads.test.mjs", "04-bench/automatic/write-batches.test.mjs", "04-bench/automatic/caller-crashes.test.mjs", "04-bench/automatic/reply-crashes.test.mjs", "04-bench/automatic/reply-paths.test.mjs", "04-bench/automatic/receipt-conditional-send.test.mjs", "04-bench/automatic/receipt-key-groups.test.mjs", "04-bench/automatic/retry-handoffs.test.mjs", "04-bench/automatic/retry-counts.test.mjs", "04-bench/automatic/after-read.test.mjs", "04-bench/automatic/receipt-actions.test.mjs", "04-bench/automatic/receipt-variants.test.mjs", "04-bench/automatic/receipt-equation.test.mjs", "04-bench/automatic/receipt-search.test.mjs", "04-bench/automatic/receipt-fields.test.mjs", "04-bench/automatic/receipt-contrast.test.mjs", "04-bench/automatic/receipt-paths.test.mjs", "04-bench/automatic/write-outcomes.test.mjs",
      "04-bench/automatic/final-reads.test.mjs", "04-bench/automatic/read-safety.test.mjs", "04-bench/automatic/event-opening.test.mjs", "04-bench/automatic/guard-labels.test.mjs", "04-bench/automatic/event-records.test.mjs", "04-bench/automatic/event-string.test.mjs", "04-bench/automatic/event-deferred.test.mjs", "04-bench/automatic/event-witnesses.test.mjs", "04-bench/automatic/event-coverage.test.mjs", "04-bench/automatic/event-message.test.mjs", "04-bench/automatic/event-task-stop.test.mjs", "04-bench/automatic/event-multiple-payload.test.mjs", "04-bench/automatic/blocked-reply.test.mjs", "04-bench/automatic/blocked-reply-controls.test.mjs", "04-bench/automatic/receipt-origin-proof.test.mjs", "04-bench/automatic/receipt-origin.test.mjs", "04-bench/automatic/receipt-criteria.test.mjs", "04-bench/automatic/reply-contrasts.test.mjs", "04-bench/automatic/claim-contrast.test.mjs", "04-bench/automatic/match-contrast.test.mjs", "04-bench/automatic/handle-contrast.test.mjs", "04-bench/automatic/endpoint-contrast.test.mjs", "04-bench/automatic/sibling-contrast.test.mjs", "04-bench/automatic/offered-record.test.mjs", "04-bench/automatic/quantity.test.mjs", "04-bench/automatic/interval-contrast.test.mjs", "04-bench/automatic/interval-contrast-multiples.test.mjs", "04-bench/automatic/stage-contrast.test.mjs", "04-bench/automatic/retry-contrast.test.mjs", "04-bench/automatic/ordering-contrast.test.mjs", "04-bench/automatic/stop-contrast.test.mjs", "04-bench/automatic/clock-contrast.test.mjs", "04-bench/automatic/blocked-alarm.test.mjs", "04-bench/automatic/followup-peer.test.mjs", "04-bench/automatic/followup-admission.test.mjs", "04-bench/automatic/event-multiple-admission.test.mjs", "04-bench/automatic/event-multiple.test.mjs", "04-bench/automatic/event-direct.test.mjs", "04-bench/automatic/event-work.test.mjs", "04-bench/automatic/alarm-choice-brief.test.mjs", "04-bench/automatic/allocation-brief.test.mjs", "04-bench/automatic/calculation-brief.test.mjs", "04-bench/automatic/event-calculations.test.mjs", "04-bench/automatic/caller-brief.test.mjs", "04-bench/automatic/reply-blocks.test.mjs", "04-bench/automatic/event-brief.test.mjs", "04-bench/automatic/decision-formula.test.mjs", "04-bench/automatic/event-clocks.test.mjs", "04-bench/automatic/event-request-lengths.test.mjs", "04-bench/automatic/event-activations.test.mjs", "04-bench/automatic/event-requests.test.mjs", "04-bench/automatic/event-refusal.test.mjs", "04-bench/automatic/input-effect.test.mjs", "04-bench/automatic/split.test.mjs", "04-bench/automatic/shared-calculation.test.mjs", "04-bench/automatic/event-record-choice.test.mjs", "04-bench/automatic/event-transaction.test.mjs", "04-bench/automatic/event-schema.test.mjs", "04-bench/automatic/event-options.test.mjs", "04-bench/automatic/writer-completion.test.mjs", "04-bench/automatic/start-assigned.test.mjs", "04-bench/automatic/start-direct.test.mjs", "04-bench/automatic/start-rules.test.mjs", "04-bench/automatic/event-rules.test.mjs", "04-bench/automatic/caller-reads.test.mjs", "04-bench/automatic/caller-continuation.test.mjs", "04-bench/automatic/decisions.test.mjs", "04-bench/automatic/caller-deferrals.test.mjs", "04-bench/automatic/caller-actions.test.mjs", "04-bench/automatic/early-inputs.test.mjs", "04-bench/automatic/early-input-review.test.mjs", "04-bench/automatic/repeat-entry.test.mjs", "04-bench/automatic/timeout-loops.test.mjs", "04-bench/automatic/recurrence-timed.test.mjs", "04-bench/automatic/iteration.test.mjs", "04-bench/automatic/recurrence.test.mjs");
  },

  recovery() {
    // The cross-store tests import these generated bindings at module
    // load. A standalone recovery job has never run the programs group.
    gate("Payment and publisher bindings for recovery", "npm", "run", "build:gamma",
      "--workspace=gamma-exp4-payments", "--workspace=gamma-exp5-publish");
    gate("Executed decisions against TLC paths", process.execPath, "--test", "04-bench/automatic/saved-slots.test.mjs", "04-bench/automatic/saved-counters.test.mjs", "04-bench/automatic/text-assemblies.test.mjs", "04-bench/automatic/admitted-replies.test.mjs", "04-bench/automatic/view-ambiguity.test.mjs", "04-bench/automatic/view-completion-fresh.test.mjs", "04-bench/automatic/view-completion.test.mjs", "04-bench/automatic/ticket-answers.test.mjs", "04-bench/automatic/matching-examples.test.mjs", "04-bench/automatic/public-answers.test.mjs", "04-bench/automatic/event-fifo-paths.test.mjs", "04-bench/automatic/start-paths.test.mjs", "04-bench/automatic/event-paths.test.mjs", "04-bench/automatic/crosscheck.test.mjs", "04-bench/automatic/deferred-review.test.mjs",
      "04-bench/automatic/initial.test.mjs");
    gate("Lean repetition of the recorded service decisions", process.execPath, "--test",
      "04-bench/automatic/iteration-lean.test.mjs");
    gate("Lean queue limits from relative timers and a shared deadline", process.execPath, "--test",
      "04-bench/automatic/bounds/elapsed.test.mjs");
    gate("Lean request bounds from bare programs", process.execPath,
      "04-bench/automatic/bounds/corpus.mjs", path.join(out, "automatic-bounds"));
    gate("Necessary missing replies on recurrent paths", process.execPath,
      "04-bench/automatic/absence-corpus.mjs", path.join(out, "automatic-bounds"));
    gate("Committed work after nonterminal handlers", process.execPath,
      "04-bench/automatic/live-work-corpus.mjs", path.join(out, "automatic-bounds"));
    gate("Generated crash schedules", process.execPath, "--test",
      "04-bench/automatic/recovery.test.mjs",
      "04-bench/automatic/delayed-write.test.mjs", "04-bench/automatic/request-limit-replay.test.mjs", "04-bench/automatic/recovery-receipts.test.mjs", "04-bench/automatic/recovery-fifo.test.mjs", "04-bench/automatic/outgoing-recovery.test.mjs",
      "04-bench/automatic/batch-recovery.test.mjs", "04-bench/automatic/recovery-settlements.test.mjs", "04-bench/automatic/recovery-timer-writes.test.mjs", "04-bench/automatic/recovery-timers.test.mjs", "04-bench/automatic/recovery-dispatch.test.mjs", "04-bench/automatic/recovery-bodies.test.mjs",
      "04-bench/automatic/request-echoes.test.mjs",
      "04-bench/automatic/reply-influence.test.mjs",
      "04-bench/automatic/reply-influence-review.test.mjs",
      "04-bench/automatic/retired-writes.test.mjs", "04-bench/automatic/loss-answer-proof.test.mjs", "04-bench/automatic/loss-details.test.mjs", "04-bench/automatic/lantern.test.mjs", "04-bench/automatic/after-loss.test.mjs", "04-bench/automatic/after-loss-audit.test.mjs");
    gate("Process recovery", "npm", "run", "test:app");
    gate("Write attempts strictly before the adapter cutoff", process.execPath,
      "04-bench/automatic/handoff/exercise.mjs", path.join(out, "handoff"));
    gate("Terminal state and view preservation in Lean", process.execPath, "--test",
      "04-bench/automatic/final-reads-lean.test.mjs");
    gate("Opening timer identity through restarts", process.execPath, "--test",
      "04-bench/automatic/fixed-alarm.test.mjs");
    gate("Lean proof of worker claim and retirement counts", process.execPath,
      "04-bench/automatic/handoff/claims.mjs");
    gate("Lean proof of restart and blind retry outcomes", process.execPath,
      "04-bench/automatic/handoff/restart.mjs");
    gate("Committed requests at the adapter boundary", process.execPath, "--test",
      "04-bench/automatic/handoff/restart.test.mjs",
      "04-bench/automatic/handoff/commit.test.mjs", "04-bench/automatic/handoff/write-starts.test.mjs",
      "04-bench/automatic/handoff/recovery-owner.test.mjs");
    gate("Ordered deadline checks across a worker restart", process.execPath, "--test",
      "04-bench/automatic/handoff/clock.test.mjs");
    gate("Managed timer, lease and reply schedules", process.execPath, "04-bench/exp7-pi/driver/probe.mjs");
    gate("Managed worker restart histories", process.execPath, "04-bench/exp7-pi/driver/restart.mjs",
      path.join(out, "managed-restarts.json"));
    process.env.GAMMA_REFUSAL_EVIDENCE = path.resolve(out, "policy-refusal");
    gate("Source diagnostics and CI evidence", process.execPath, "--test", "04-bench/automatic/progress.test.mjs", "04-bench/automatic/service.test.mjs", "04-bench/automatic/terminal.test.mjs", "04-bench/automatic/requests.test.mjs", "04-bench/automatic/recipient.test.mjs", "04-bench/automatic/lineage.test.mjs", "04-bench/automatic/history.test.mjs", "04-bench/automatic/origin-execution.test.mjs", "04-bench/verify-cli.test.mjs", "04-bench/outcomes.test.mjs", "04-bench/outcome-controls.test.mjs", "04-bench/outcome-graph.test.mjs",
      "04-bench/attempts.test.mjs", "04-bench/windows.test.mjs", "04-bench/automatic/timing.test.mjs", "04-bench/counts.test.mjs", "04-bench/deadlines.test.mjs", "04-bench/resources.test.mjs", "04-bench/observations.test.mjs", "04-bench/public-views.test.mjs", "04-bench/reply-flags.test.mjs", "04-bench/send-rules.test.mjs", "04-bench/modules.test.mjs", "04-bench/policy.test.mjs", "04-bench/policy-preservation.test.mjs", "04-bench/progress.test.mjs", "04-bench/timers.test.mjs", "04-bench/deferred-timers.test.mjs",
      "04-bench/authority.test.mjs", "04-bench/restore.test.mjs", "04-bench/rounds.test.mjs", "scripts/evidence.test.mjs", "scripts/witness-evidence.test.mjs", "scripts/compare.test.mjs", "scripts/prepare-tlc.test.mjs", "scripts/starter.test.mjs");
    gate("Delivery decisions, SQLite rows and adapter calls", process.execPath, "--test",
      "04-bench/litter/phone-copy.test.mjs", "04-bench/delivery-audit/copies.test.mjs",
      "04-bench/delivery-audit/learn-copies.test.mjs",
      "04-bench/delivery-audit/audit.test.mjs", "04-bench/delivery-audit/delays.test.mjs",
      "04-bench/delivery-audit/disputes.test.mjs", "04-bench/delivery-audit/orders.test.mjs");
    gate("TLC mutations and trace replay", "npm", "run", "verify:tla");
  },
};

try {
  if (gate("Compiler", "npm", "run", "build:compiler") &&
      gate("Verification group coverage", process.execPath, "--test", "scripts/verify-groups.test.mjs")) {
    await runGroups(checks, selected);
  }
} catch (e) {
  results.push({ name: "Verification infrastructure", ok: false });
  console.error(e);
} finally {
  const ok = results.every(r => r.ok);
  const group = process.argv[2] === "--group" ? process.argv[3] : undefined;
  writeFileSync(path.join(out, "summary.json"), JSON.stringify({ ok, group, results }, null, 2) + "\n");
  const summary = group ? partialSummary(group, results, renderSummary) : renderSummary(results);
  writeFileSync(path.join(out, "summary.md"), summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log("\n" + summary + "\nEvidence in " + out);
  if (!ok) process.exitCode = 1;
}

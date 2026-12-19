// Compare a checked common program, discharge scalar cut points, and insist
// on a second, concrete execution before reporting an observable difference.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ArithmeticError, ProtocolError, RefinementError } from "../../runtime/src/index.ts";
import { compile, hash, requireThat } from "./model/load.mjs";
import { describe, sameValue } from "./model/compare-runtime.mjs";
import { examples, hints } from "./model/sample-values.mjs";
import { advance } from "./model/decision-model.mjs";
import { model, wire } from "./model/solver-values.mjs";
import { replayOrder } from "./model/order-replay.mjs";
import { launchQueries } from "./model/refine-launch.mjs";
import { inductionPlan } from "./model/induction.mjs";
import { and, or } from "./model/induction-logic.mjs";

const [compiler, ...args] = process.argv.slice(2);
const report = {
  schema: 1, status: "unverified", proven: [], obligations: [], normalizations: [],
  scope: "Equal decisions, views and runtime enforcement from a fresh start, allowing private task fields to be renamed.",
  migration: { status: "unverified", from: null, to: null, tags: [], reason: "No matched program pair." },
  assumptions: ["Both runs receive the same valid inputs, safe integer clock readings and attempt IDs."],
  limits: [
    "The separate migration check covers tags, terminal status and typed payloads of valid snapshots. It excludes live protocol compatibility, pending work and recovery.",
    "Static claims, actual stored rows, direct helper callers, hosts and external outcomes are outside the comparison.",
    "Both versions can fail in the same way. Replaced scalar computations must succeed whenever reached.",
    "A structural match establishes neither a reachable decision nor the existence of a valid input. Scalar solver obligations check the domain separately.",
  ],
};
let out;

function invoke(command, args, input) {
  const result = spawnSync(command, args, { input, encoding: "utf8", timeout: 10000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  requireThat(result.status === 0 && !result.stderr.trim(), result.stderr.trim() || "Unexpected " + command + " failure");
  return result.stdout.trim();
}

async function load(file, expected, includeRules) {
  const runtime = new URL("./model/compare-runtime.mjs", import.meta.url).href;
  const probe = await compile(compiler, file, runtime);
  const { digest } = probe;
  requireThat(hash(expected) === digest, "Program changed between checking and compilation");
  const entries = Object.entries(probe.bindings).filter(([name, value]) => name.endsWith("Machine") && describe(value?.protocol));
  requireThat(entries.length === 1, "Expected one compiled executable");
  const [[name, entry]] = entries;
  const { layout, ignored: count } = describe(entry.protocol);
  // The probe exposes input shapes but strips owner rules. Replay with the
  // ordinary runtime unless the caller explicitly asked to exclude them.
  const executable = includeRules ? await compile(compiler, file) : probe;
  requireThat(executable.digest === digest, "Program changed before replay");
  const { bindings } = executable;
  const machine = bindings[name];
  requireThat(machine.protocol.guarded === (includeRules && count > 0), "Unexpected enforcement mode");
  const info = {
    file, digest, name: machine.name, version: machine.version,
    enforcements: count, ignoredEnforcements: includeRules ? 0 : count,
  };
  return {
    machine, info, layout, key: bindings.gammaEntry?.model?.key, hints: hints(bindings, machine),
    views: bindings[name.slice(0, -"Machine".length) + "Views"] ?? {},
  };
}

// RefinementError exposes the predicate spelling. Equality of accepted
// integers alone does not justify replacing an assertion inside a decision.
// Check the original candidate on each validated handler domain, including
// unreachable handlers, with no assumptions about previous successful steps.
function checkBounds(aliases, info, index) {
  const p = inductionPlan(compiler, info.file, info.digest);
  function check(plan, source) {
    requireThat(!plan.error && !plan.gaps.length && plan.handlers.length,
      "Incomplete evaluation for changed integer bounds");
    const domains = [], failures = [];
    for (const h of plan.handlers) {
      // Public results of a fresh instance are read only after the
      // state has passed its own protocol. Never assume that an earlier
      // decision succeeded to prove its own safety, or that an arbitrary
      // old state has already passed the candidate validator.
      const saved = plan === p.snapshots && /^view v\d+$/.test(h.event);
      const domain = and([h.domain, h.valid ?? "true", saved ? h.committed ?? "true" : "true"]);
      domains.push(domain);
      for (const site of h.sites) {
        requireThat(site.safe && !site.text, "Unsupported evaluation at " + site.label);
        failures.push(and([domain, site.when, "(not " + site.safe + ")"]));
      }
    }
    if (!failures.length) return;
    const smt = plan.smt + "(push 1)\n(assert " + and(domains) + ")\n(check-sat)\n(pop 1)\n" +
      "(assert " + or(failures) + ")\n(check-sat)\n";
    solve({ label: source + " checks for " + aliases.join(", "), kind: "bounds", smt }, index++);
  }
  check(p, "candidate decision");
  if (p.snapshots) check(p.snapshots, "candidate view");
  report.equalBounds = aliases;
  report.normalizations.push("equal integer bounds on " + aliases.join(", "));
  report.limits.push("Rejected inputs, direct validator calls and reads of unvalidated states may display different refinement predicates.");
}

function solve(query, index) {
  const item = { label: query.label, digest: hash(query.smt), status: "unknown" };
  if (query.kind === "launch-field") {
    const { smt, ...metadata } = query;
    Object.assign(item, metadata);
  }
  if (query.kind === "reaction") Object.assign(item, { kind: query.kind, reference: query.reference });
  if (query.kind === "bounds") item.kind = "bounds";
  const order = query.kind === "order";
  if (order) item.kind = "order";
  const saved = query.kind === "migration";
  if (saved) item.planDigest = hash(JSON.stringify(query));
  if (saved || order) Object.assign(item, { variables: query.variables, strings: query.strings });
  (saved ? report.migration : report).obligations.push(item);
  if (out) {
    item.file = (saved ? "migration-" : "obligation-") + (index + 1) + ".smt2";
    writeFileSync(join(out, item.file), query.smt, { flag: "wx" });
  }
  if (!report.solver) {
    report.solver = invoke("z3", ["--version"]);
    report.limits.push("Scalar proofs trust Z3 and the compiler's translation to integer and Boolean formulas.");
  }
  const z3 = script => invoke("z3", ["-in", "-smt2", "-T:6"], script);
  const response = z3(query.smt);
  // First check non-vacuity. Ask whether the order could change the
  // first error, or a replaced computation can fail or disagree.
  if (response === "sat\nunsat") {
    item.status = "proved";
    return;
  }
  requireThat(response === "sat\nsat", "No definitive result on a nonempty domain for " + query.label);
  if (query.kind === "launch-field") {
    item.status = "model";
    throw Error("Could not establish the fresh field equality in " + query.label);
  }
  if (query.kind === "bounds") {
    item.status = "model";
    throw Error("Could not exclude an observable refinement error in " + query.label);
  }
  // A computation can both overflow on one input and silently change a
  // different one. Prefer a replayable result over an unrelated trap.
  const narrower = query.smt + "(assert bothDefined)\n(check-sat)\n";
  const focused = order ? null : z3(narrower);
  if (!order) requireThat(["sat\nsat\nsat", "sat\nsat\nunsat"].includes(focused), "Inconclusive model selection");
  const defined = focused === "sat\nsat\nsat";
  item.status = "model";
  if (order) item.modelScope = "Valid arguments to the two unchanged calls. Repeated reads of a field agree. Other inputs vary independently.";
  else item.bothDefined = defined;
  if (query.kind === "reaction") item.modelScope = "Replaced expressions on the " + query.reference + " path.";
  const names = query.variables.map(v => v.id);
  if (!names.length) return (item.assignment = {});
  const prefix = (defined ? focused : response) + "\n";
  const values = z3((defined ? narrower : query.smt) + "(get-value (" + names.join(" ") + "))\n");
  requireThat(values.startsWith(prefix), "Solver did not repeat the model");
  return (item.assignment = model(query, values.slice(prefix.length)));
}

function difference(a, b, path = "") {
  if (sameValue(a, b)) return;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const suffix = Array.isArray(a) ? "[" + k + "]" : (path ? "." : "") + k;
      const change = difference(Object.hasOwn(a, k) ? a[k] : undefined, Object.hasOwn(b, k) ? b[k] : undefined, path + suffix);
      if (change) return change;
    }
  }
  return { path, before: a === undefined ? { absent: true } : a, after: b === undefined ? { absent: true } : b };
}

// A model denotes a typed old record. Validate it against both actual
// readers before invoking the generated migration. There is no history
// here, so this evidence never constitutes a changed fresh decision.
function savedExample([before, after], item) {
  const { assignment: data, label: tag } = item;
  function record(entries) {
    const groups = new Map();
    for (const [path,x] of entries) {
      const [first,...rest] = path;
      requireThat(first, "Missing saved field name");
      if (!groups.has(first)) groups.set(first, []);
      groups.get(first).push([rest,x]);
    }
    return Object.fromEntries([...groups].map(([name,parts]) => {
      if (parts.every(([path]) => path.length)) return [name,record(parts)];
      requireThat(parts.length === 1, "Ambiguous saved field " + name);
      return [name,parts[0][1]];
    }));
  }
  const { context = {}, value } = wire(record(Object.entries(data).map(([path,x]) => [path.split("."),x])));
  const state = { tag, value };
  const from = before.machine.version, to = after.machine.version;
  for (const { machine } of [before, after]) {
    machine.protocol.context(context);
    machine.protocol.state(from, state);
  }
  const example = { input: { from, state, context }, replayed: true, reachability: "unknown" };
  let result, phase = "migrate";
  try {
    result = after.machine.migrate(from, state, context);
    phase = "validate";
    after.machine.protocol.state(to, result);
  } catch (error) {
    if (!(error instanceof ArithmeticError || error instanceof ProtocolError || error instanceof RefinementError)) throw error;
    requireThat(!item.bothDefined, "Generated migration failed on a defined solver result");
    return { ...example, phase, error: { name: error.name, message: error.message } };
  }
  const change = difference(state, result);
  requireThat(item.bothDefined && change, "Generated migration did not reproduce the scalar model");
  return { ...example, change };
}

function checkMigration(pair, plan) {
  const { pending, ...migration } = plan;
  report.migration = migration;
  // Every tag has exactly one disposition. Only a complete schema
  // licenses direct copies. A missing query never defaults to success.
  const tags = pending?.tags ?? migration.tags;
  const checks = pending?.checks ?? [];
  const names = checks.map(c => c.query?.label ?? c.label);
  requireThat(new Set(tags).size === tags.length && new Set(names).size === names.length &&
    names.every(name => tags.includes(name)), "Inconsistent migration inventory");
  migration.arms = tags.map(tag => {
    const i = names.indexOf(tag);
    return i < 0 ? { tag, method: "copy" } :
      { tag, method: checks[i].query ? "calculation" : "unsupported", obligation: i };
  });
  if (!pending) return;
  migration.obligations = [];
  migration.scope = "Valid old snapshots and contexts. Reachability is unknown.";
  const failures = [];
  for (const [i, { query, reason, label }] of checks.entries()) {
    if (!query) {
      migration.obligations.push({ label, status: "unsupported", reason });
      failures.push(reason);
      continue;
    }
    requireThat(query.kind === "migration", "Unexpected migration query");
    try {
      if (!solve(query, i)) continue;
      const item = migration.obligations[i];
      const example = savedExample(pair, item);
      item.example = example;
      const what = example.change ? "Changed " + example.change.path : example.error.message;
      failures.push(reason + ". Typed snapshot replay. " + what);
    } catch (error) {
      // Unsupported or missing solver evidence cannot establish a saved
      // payload claim, and must not suppress a separate fresh proof.
      migration.obligations[i].error = error.message;
      failures.push(reason + ". " + error.message);
    }
  }
  if (failures.length) migration.reason = failures.join(" ");
  else if (migration.obligations.length && migration.obligations.every(x => x.status === "proved")) {
    Object.assign(migration, { status: "proved", tags: pending.tags, reason: null });
  }
}

function replay(pair, query, assignment) {
  const [first] = pair;
  const atMs = query.kind === "initial" ? assignment.now : 0;
  const fields = Object.keys(first.layout.args);
  const seeds = query.kind === "initial" ? [{}] : examples(first, ["record", first.layout.args], 12);
  let failure;
  for (const seed of seeds) {
    const init = Object.fromEntries(fields.map(k => [k, Object.hasOwn(assignment, k) ? assignment[k] : seed[k]]));
    if (first.key) init[first.key] = JSON.stringify(["scope", "request"]);
    const input = { atMs, init };
    let a, b;
    try {
      [a, b] = pair.map(p => advance(p, undefined, input).observation);
    } catch (error) {
      failure ??= error.name + " " + error.message;
      // A possible trap is an unproved obligation. It is not reported as
      // a changed outcome or silently treated as successful equivalence.
      continue;
    }
    if (!a.accepted || !b.accepted) continue;
    const delta = difference(a, b);
    if (delta) return { ...delta, input, replayed: true };
  }
  if (failure) throw new Error("Replay failed on a scalar model. " + failure);
}

try {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: { json: { type: "boolean" }, out: { type: "string" }, "decisions-only": { type: "boolean" }, "require-migration": { type: "boolean" } },
  });
  requireThat(positionals.length === 2, "Expected gamma refine <before.gamma> <after.gamma>");
  report.requireMigration = !!values["require-migration"];
  const includeRules = !values["decisions-only"];
  report.enforcement = includeRules ? "included" : "excluded";
  if (!includeRules) {
    report.scope = "Equal decisions and views from a fresh start without runtime enforcement, allowing private task fields to be renamed.";
    report.limits.unshift("Owner rules are excluded. The deployed programs may accept different requests or replies.");
  }
  if (values.out !== undefined) { mkdirSync(values.out); out = values.out; }
  const plan = JSON.parse(invoke(compiler, ["__refine-plan", ...positionals]));
  const pair = await Promise.all([
    load(positionals[0], plan.before, includeRules), load(positionals[1], plan.after, includeRules),
  ]);
  [report.before, report.after] = pair.map(p => p.info);
  const [left, right] = plan.slots;
  requireThat(left.length === right.length, "Unequal private frame sizes");
  report.renamed = left.flatMap((before, i) => before === right[i] ? [] : [{ before, after: right[i] }]);
  requireThat(plan.migration?.from === report.before.version && plan.migration?.to === report.after.version,
    "Unexpected migration versions.");
  checkMigration(pair, plan.migration);
  report.incomingMigration = plan.incomingMigration;
  const common = includeRules ? plan.guardedCommon : plan.common;
  requireThat(typeof common === "string", "Executable enforcement rules changed or could not be matched.");
  report.commonDigest = hash(common);
  report.normalizations = plan.normalizations ?? [];
  if (plan.queries.some(query => query.kind === "launch-field")) {
    plan.queries = launchQueries(compiler, pair, plan.queries);
    report.limits.push(
      "Saved field equalities require creation by these programs. They exclude migrated, imported and preloaded state.",
      "The writer check covers every entry and stay in the listed states, even if its guard is false.",
      "A separate check requires an admissible incoming path. It may be unreachable from initialization.",
    );
  }
  if (plan.queries.some(query => query.kind === "order")) {
    report.limits.push("Reordering unchanged calls must preserve the first public error. A matching error does not establish success.");
  }
  if (plan.queries.some(query => query.kind === "reaction")) {
    report.limits.push(
      "Handler proofs consider every validated input state. A model need not be reachable from a fresh start.",
      "For handler models, bothDefined covers only replaced expressions on the reference path. A different branch may fail before committing.",
    );
  }
  for (const [i, query] of plan.queries.entries()) {
    const assignment = solve(query, i);
    if (!assignment) continue;
    if (query.kind === "order") {
      report.limits.push("Helper arguments only suggest inputs. Only a first caller event at time zero with rules enabled can show a changed error.");
      const change = includeRules && replayOrder(pair, assignment);
      requireThat(change, "The first error may depend on call order. No path from a fresh start was established.");
      report.change = change;
      break;
    }
    requireThat(query.kind !== "reaction", query.label + " may differ or fail. No path from a fresh start was established.");
    const change = replay(pair, query, assignment);
    requireThat(change, query.label + " may differ or fail. No different successful start was reproduced.");
    report.change = change;
    break;
  }
  if (report.change) report.status = "changed";
  else {
    if (plan.equalBounds.length) checkBounds(plan.equalBounds, report.after, plan.queries.length);
    report.proven.push("freshDecisionEquivalence");
    if (report.requireMigration) {
      requireThat(report.migration.status === "proved", "Saved payloads unverified. " + report.migration.reason);
      report.proven.push("savedPayloadPreservation");
    }
    report.status = "proved";
  }
} catch (error) { report.error = error.message; }

if (out) {
  try { writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" }); }
  catch (error) { report.error = error.message; report.status = "unverified"; report.proven = []; }
}
if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log(report.status.toUpperCase(), report.error ?? (report.change ? "Different fresh decisions." : report.scope));
  if (report.before && report.after) {
    const action = report.enforcement === "included" ? "Included" : "Excluded";
    console.log(`  ${action} enforcement rules (${report.before.enforcements} before, ${report.after.enforcements} after).`);
  }
  if (report.change) {
    console.log("  Start", JSON.stringify(report.change.input));
    if (report.change.event) console.log("  Then dispatch", JSON.stringify(report.change.event), "Both SQLite transactions rolled back.");
    console.log(" ", report.change.path, JSON.stringify(report.change.before), "→", JSON.stringify(report.change.after));
  }
  for (const rename of report.renamed ?? []) console.log("  Private slot", rename.before, "→", rename.after);
  if (report.status === "proved" && report.normalizations.length) console.log("  Matched using", report.normalizations.join(", "));
  const existing = report.incomingMigration;
  if (existing?.status === "unverified") console.log("  Existing migration not established.", existing.reason);
  const m = report.migration;
  if (m.from !== null && (report.requireMigration || m.from !== m.to)) {
    console.log("  Saved payloads", "v" + m.from, "→", "v" + m.to, m.status.toUpperCase(), m.reason ?? m.tags.join(", "));
  }
  for (const item of m.obligations ?? []) {
    console.log("  Migration for", item.label, item.status);
    if (item.example) console.log("  Typed snapshot, reachability unknown", JSON.stringify(item.example));
  }
  for (const o of report.obligations) console.log(" ", o.label, o.status, o.assignment ? JSON.stringify(o.assignment) : "", o.modelScope ?? "");
  for (const line of [...report.assumptions, ...report.limits]) console.log(" ", line);
}
process.exitCode = { proved: 0, changed: 1, unverified: 2 }[report.status];

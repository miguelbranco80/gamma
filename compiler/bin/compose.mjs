// Two concrete clients share a worker or use independent stores.
// Environment and policy are trusted review inputs, never inferred from code.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compile, fields, hash, read, requireThat, samples } from "./model/load.mjs";
import { Mismatch, observe, summary } from "./model/observe.mjs";
import { worker } from "./model/worker.mjs";
import { render } from "./model/render.mjs";
import { check } from "./model/check.mjs";
import { replay } from "./model/replay.mjs";

const [compiler, file, ...args] = process.argv.slice(2);
const report = {
  schema: 1, file, status: "invalid",
  bounds: { clients: 2, callsPerClient: 1, workers: 1, batchSize: 2, time: 0, attempt: 1 },
  limits: [
    "Two concrete clients, at most one local call each. Sampled replies, one pending operation per participant.",
    "Each scoped request has one fixed owner. Duplicate tickets, reassignment and rollback are outside the model.",
    "One atomic FIFO handoff per store. No timers, deferred events, upgrades, storage faults or adapter code.",
    "The recipient and public policy are explicit TLA+ inputs. Scheduling is weakly fair.",
    "Each progress group assumes strong fairness of the listed external answers per store. No assumed local delivery.",
  ],
};
let output, temporary;
try {
  const { values } = parseArgs({ args, options: {
    writer: { type: "string" }, model: { type: "string" }, out: { type: "string" },
    independent: { type: "boolean" }, json: { type: "boolean" }, require: { type: "string", multiple: true },
  } });
  requireThat(values.writer && values.model, "gamma compose requires --writer worker.gamma --model pair.json");
  if (values.out) { mkdirSync(values.out); output = values.out; }
  else { temporary = mkdtempSync(join(tmpdir(), "gamma-compose-")); output = temporary; }
  const independent = values.independent ?? false;
  if (independent) {
    report.bounds.workers = 2;
    report.bounds.batchSize = 1;
  }
  report.deployment = independent ? "independent" : "shared";
  report.placement = { distinctTickets: 2, ownerByClient: independent ? [1, 2] : [1, 1], reassignment: false };
  report.writer = values.writer;
  const base = dirname(values.model);
  const config = JSON.parse(read(values.model));
  fields(config, ["schema", "contract", "recipient", "policy", "invariants", "witnesses", "progress", "commands"], ["independentWitnesses"]);
  requireThat(config.schema === 1, "Unsupported pair model");
  const caller = await compile(compiler, file);
  const helper = await compile(compiler, values.writer);
  requireThat(caller.bindings.gammaEntry?.model && helper.bindings.default?.machine, "Need a keyed task and local worker");
  const model = samples(caller.bindings.gammaEntry.model, resolve(base, config.contract));
  const recipient = read(resolve(base, config.recipient));
  const policy = read(resolve(base, config.policy));
  const template = read(new URL("./model/Pair.tla.in", import.meta.url));
  report.inputs = { ...model.inputs, intent: hash(read(values.model)), caller: caller.digest, worker: helper.digest,
    recipient: hash(recipient), policy: hash(policy), template: hash(template) };
  report.progress = config.progress;
  const tables = { callers: observe(model), worker: worker(model, helper.bindings.default, config.commands) };
  report.clients = summary(tables.callers);
  report.worker = { frames: tables.worker.nodes.length, edges: tables.worker.rows.flat().length,
    batches: tables.worker.starts.length, events: tables.worker.events };
  const pair = render(template, model, tables, config, recipient, policy, independent);
  report.properties = pair.properties;
  report.witnesses = {};
  report.replayed = {};
  for (const name of values.require ?? []) {
    requireThat(pair.properties.includes(name) || pair.witnesses.includes(name), "Missing required check " + name);
  }
  writeFileSync(join(output, "transitions.json"), JSON.stringify(tables, null, 2) + "\n");
  writeFileSync(join(output, "Pair.tla"), pair.tla);
  report.modelHash = hash(pair.tla);
  report.status = "unverified";
  report.tlc = check(output, "Pair", pair.cfg);
  if (report.tlc.violated) {
    report.status = "counterexample";
    report.message = report.tlc.violated;
    report.trace = report.tlc.trace;
    // A divergent replay is evidence about the abstraction. Preserve the
    // original model violation and report the mismatch independently.
    try {
      report.replayedPrefix = await replay(report.trace, model, helper.bindings.default, config, tables, independent);
    } catch (error) {
      report.replayError = error.message;
    }
  } else {
    for (const name of pair.witnesses) {
      const result = check(output, name, "SPECIFICATION Spec\nINVARIANT Never_" + name + "\n");
      requireThat(result.violated === "Never_" + name && result.trace?.length,
        "Missing reachable prefix " + name);
      report.witnesses[name] = result.trace;
      report.replayed[name] = await replay(result.trace, model, helper.bindings.default, config, tables, independent);
    }
    report.status = "bounded";
  }
} catch (e) {
  report.message = e.message;
  if (e instanceof Mismatch) {
    report.status = "sample-mismatch";
    Object.assign(report, { trace: e.path, expected: e.expected, actual: e.actual });
  }
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
}
if (report.status !== "bounded") process.exitCode = 1;
const data = JSON.stringify(report, null, 2);
if (output && !temporary) writeFileSync(join(output, "report.json"), data + "\n");
if (args.includes("--json")) console.log(data);
else {
  console.log(report.status.toUpperCase(), file, report.writer ?? "", report.message ?? "");
  if (report.placement) console.log("  Assumed stores for two distinct tickets:", report.placement.ownerByClient.join(", "));
  if (report.tlc) console.log(" ", report.tlc.states, "distinct states.", report.properties.join(", "));
  for (const [name, trace] of Object.entries(report.witnesses ?? {})) console.log("  Reached", name, "in", trace.length, "steps. SQLite replayed", report.replayed?.[name] ?? 0);
  for (const step of report.trace ?? []) console.log(" ", step.at, "client", step.caller, step.event, step.answer ?? "");
  if (report.replayedPrefix) console.log("  SQLite replayed the finite prefix of", report.replayedPrefix, "steps.");
  if (report.replayError) console.log("  Replay diverged:", report.replayError);
  for (const limit of report.limits) console.log(" ", limit);
  for (const group of report.progress ?? []) console.log("  Assumed progress:", group.join(" or "));
}

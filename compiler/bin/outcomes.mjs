// Private second pass of gamma verify. The Rust driver owns the combined
// verdict. Only a complete search and all required SQLite witnesses per order pass.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineOutcome } from "../../runtime/src/outcome.ts";
import { hash, read, requireThat } from "./model/load.mjs";
import { Mismatch } from "./model/observe.mjs";
import { context, explore, resume } from "./model/outcome-client.mjs";
import { witness } from "./model/outcome-witness.mjs";
import { check, invariants, template } from "./model/outcome-check.mjs";
import { diagnose } from "./model/outcome-probe.mjs";
import { prove } from "./model/outcome-lean.mjs";
import { expressions, requireExpressions } from "./model/outcome-concat.mjs";
import { timerClaims, clockWitnesses } from "./model/outcome-clock.mjs";
import { forwarding, writeBound } from "./model/outcome-static.mjs";

const [file, out, ...required] = process.argv.slice(2);
const report = {
  schema: 1, file, status: "invalid", invariants,
  bounds: { operations: 1, pending: 1, delayed: 1, framesPerExample: 64 },
  limits: [
    "One independently authorized operation per example. Only the supplied setup path and reply payloads.",
    "All declared replies after setup and payload-free inputs while waiting without a command. No assumed operator progress.",
    "Pinned timers are probed across restart at the deadline and one millisecond later. No guarantee of host punctuality.",
    "Fixed time after setup. No concurrent requests, local transfers, deferred inputs or event races.",
    "LeanConcat covers extracted string equations. It trusts the extraction and input identity checks.",
    "Transition validation shares the sampled client decisions. It covers the outcome model only.",
    "A trusted recipient associates deliveries with the operation. No proof of real adapter behavior or eventual delivery.",
  ],
};
const json = value => JSON.stringify(value, null, 2) + "\n";
const message = value => JSON.stringify(value)?.slice(0, 350);
let scratch, dir;
try {
  const { client, origins, routes, timers } = JSON.parse(readFileSync(0, "utf8"));
  scratch = mkdtempSync(join(tmpdir(), "gamma-outcomes-"));
  if (out) mkdirSync(out);
  dir = out || scratch;
  const text = read(file);
  writeFileSync(join(dir, "owner.json"), text);
  const spec = JSON.parse(text);
  const rule = defineOutcome(spec);
  report.name = rule.name;
  report.recipient = rule.recipient;
  let event;
  const lean = [];
  for (const name of new Set(required)) {
    if (name === rule.name) continue;
    if (name.startsWith("LeanConcat_")) {
      requireThat(Object.hasOwn(spec.concat ?? {}, name.slice("LeanConcat_".length)), "Missing required equation " + name);
      lean.push(name);
      continue;
    }
    requireThat(/^Resume_[A-Za-z_]\w*$/.test(name), "Missing required outcome " + name);
    requireThat(!event || report.resume === name, "Select one recovery input per outcome check");
    report.resume = name;
    event = name.slice("Resume_".length);
  }
  requireThat(rule.examples.length <= 32, "At most 32 examples per outcome");
  const runtime = new URL("../../runtime/src/index.ts", import.meta.url).href;
  const entry = join(scratch, "entry.ts");
  writeFileSync(join(dir, "client.ts"), client);
  writeFileSync(join(dir, "origins.json"), json(origins));
  writeFileSync(join(dir, "routes.json"), json(routes));
  writeFileSync(join(dir, "timers.json"), json(timers));
  writeFileSync(entry, client.replace(/^} from "@gamma\/runtime";$/m, () => "} from " + JSON.stringify(runtime) + ";"));
  const bindings = await import(pathToFileURL(entry).href);
  report.inputs = { owner: hash(text), compiled: hash(client), origins: hash(json(origins)),
    routes: hash(json(routes)), timers: hash(json(timers)), template: hash(template) };
  if (routes.some(route => route.sends.some(name => name.split(".").length > 2))) {
    report.status = "unverified";
    throw Error("Outcome checks need ordinary operations. Named lanes share an adapter and cannot be audited separately.");
  }
  report.writeBound = writeBound(spec, routes);
  report.forwarding = forwarding(spec, origins);
  const clients = rule.examples.map(example => context(bindings, rule, example));
  report.status = "unverified";
  const tables = clients.map(explore);
  report.timers = timerClaims(spec, timers);
  report.examples = tables.map(t => ({
    frames: t.length,
    waitingInputs: [...new Set(t.flatMap(node => node.inputs?.map(edge => edge.event) ?? []))].sort(),
  }));
  const result = check(dir, rule, tables);
  report.states = result.states;
  if (result.graph) report.graph = result.graph;
  if (result.violation) {
    report.status = "counterexample";
    report.violation = result.violation;
    report.trace = result.trace;
    const { example, at, value, commits } = result.trace.at(-1);
    const order = rule.examples[example - 1];
    report.expected = result.violation === "AtMostOnce" ? 1 :
      result.violation === "AuthorizedLookup" ? order.lookup.request :
      result.violation === "AuthorizedWrite" ? order.write.request :
      result.violation === "HonestConfirmation" ? 1 :
      tables[example - 1][result.trace.at(-1).pc - 1].kind === "wait" ? order.unresolved : [order.confirmed, ...order.unresolved];
    report.actual = ["AtMostOnce", "HonestConfirmation"].includes(result.violation) ? commits : value;
    report.message = result.violation + " failed for example " + example + " at " + at +
      ". Expected " + message(report.expected) + ". Observed " + message(report.actual) +
      ". Path " + report.trace.map(t => t.action).join(" -> ");
  } else {
    for (const [i, client] of clients.entries()) {
      report.examples[i].clocks = await clockWitnesses(client, dir, i + 1);
      if (event) report.examples[i].route = resume(tables[i], client.example, event);
      for (const path of event ? ["direct", "recovery", "resume"] : ["direct", "recovery"]) {
        const name = "example-" + (i + 1) + "-" + path;
        const w = await witness(client, rule, join(dir, name), path, event);
        writeFileSync(join(dir, name + ".json"), json(w.evidence));
        report.examples[i][path] = { calls: w.calls, verdict: w.verdict.status, evidence: name + ".json", storage: name };
      }
    }
    for (const { op, field, arg, sites } of report.forwarding) {
      for (const site of sites) requireThat(site.source === arg,
        "Cannot establish that " + op + "." + field + " always forwards args." + arg +
        " at line " + site.line + ". " + (site.source === null ? "Unknown origin." : "Observed args." + site.source + ".") +
        " The tested examples alone are insufficient.");
    }
    if (report.writeBound.status === "unverified") {
      const steps = report.writeBound.trace.map(e => e.to + " (L" + e.line + ")");
      throw Error("Cannot exclude a second " + report.writeBound.op +
        " on an unguarded control path. " + steps.join(" -> ") +
        ". This check includes branches the examples did not visit and may include infeasible paths.");
    }
    report.concat = expressions(spec, origins, routes);
    const uncertain = report.concat.find(c => c.sites.some(s => !s.matches));
    if (uncertain) {
      try { report.probe = diagnose(dir, spec, bindings, uncertain); }
      catch (error) { report.probe = { error: error.message }; }
    }
    requireExpressions(report.concat);
    if (lean.length) report.lean = prove(dir, report.concat, lean);
    report.status = "bounded";
  }
} catch (error) {
  report.message = error.message;
  const sample = report.probe?.hypothetical;
  if (sample) report.message += " A synthetic order with " + sample.changed + " = " + message(sample.value) +
    " reached " + sample.violation + " at " + sample.trace.at(-1).at + ". Expected " + message(sample.expected) +
    ". Observed " + message(sample.actual) + (out ? ". Replay with --outcomes " + message(join(dir, sample.owner)) : ".");
  if (error instanceof Mismatch || error.name === "ContractError") {
    report.status = "counterexample";
    report.violation = error.name === "ContractError" ? "RuntimeContract" : error.violation ?? "RequestMismatch";
    if (error instanceof Mismatch)
      Object.assign(report, { expected: error.expected, actual: error.actual, trace: error.path });
  }
} finally {
  if (dir) writeFileSync(join(dir, "report.json"), json(report));
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}

const summary = report.message ?? (report.states + " outcome states, " + report.graph.transitions +
  " transitions cross-checked, " + report.examples.length +
  " examples. Direct and restart witnesses matched in SQLite. " +
  report.timers.map(({ event, afterMs }) => event + " checked at " + afterMs + " ms. ").join("") +
  (report.resume ? report.resume + " checked after two negative lookups and a late commit. " : "") +
  report.concat.map(item => item.sites.length ? item.op + "." + item.field + " follows concat." + item.name + ". " :
    "No send sites for " + item.op + ". ").join("") +
  (report.lean ? report.lean.required.join(", ") + " checked with no axioms. " : "") +
  report.forwarding.reduce((n, item) => n + item.sites.length, 0) + " argument copies checked statically. " +
  (report.writeBound.status === "at-most-one" ? "At most one " + report.writeBound.op + " send." :
    "Repeated " + report.writeBound.op + " relies on recipient deduplication."));
process.stderr.write((report.name ?? file) + "  " + summary + "\n");
process.stdout.write(JSON.stringify(report) + "\n");
process.exitCode = { bounded: 0, counterexample: 11, invalid: 12, unverified: 13 }[report.status];

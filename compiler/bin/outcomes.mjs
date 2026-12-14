// Private second pass of gamma verify. The Rust driver owns the combined
// verdict. Only a complete search and both SQLite witnesses per order pass.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineOutcome } from "../../runtime/src/outcome.ts";
import { compile, hash, read, requireThat } from "./model/load.mjs";
import { Mismatch } from "./model/observe.mjs";
import { context, explore, witness } from "./model/outcome-client.mjs";
import { check, invariants, template } from "./model/outcome-check.mjs";

const [compiler, program, file, out, ...required] = process.argv.slice(2);
const report = {
  schema: 1, file, status: "invalid", invariants,
  bounds: { operations: 1, pending: 1, delayed: 1, framesPerExample: 64 },
  limits: [
    "One independently authorized operation per example. Only the supplied setup path and reply payloads.",
    "All declared reply tags after setup. Fixed time after setup. No concurrent requests, local transfers or further input events.",
    "A trusted recipient associates deliveries with the operation. No proof of real adapter behavior or eventual delivery.",
  ],
};
const json = value => JSON.stringify(value, null, 2) + "\n";
const message = value => JSON.stringify(value)?.slice(0, 350);
let scratch, dir;
try {
  scratch = mkdtempSync(join(tmpdir(), "gamma-outcomes-"));
  if (out) mkdirSync(out);
  dir = out || scratch;
  const text = read(file);
  writeFileSync(join(dir, "owner.json"), text);
  const rule = defineOutcome(JSON.parse(text));
  report.name = rule.name;
  report.recipient = rule.recipient;
  for (const name of required) requireThat(name === rule.name, "Missing required outcome " + name);
  requireThat(rule.examples.length <= 32, "At most 32 examples per outcome");
  const { bindings, digest } = await compile(compiler, program);
  report.inputs = { owner: hash(text), compiled: digest, template: hash(template) };
  const clients = rule.examples.map(example => context(bindings, rule, example));
  report.status = "unverified";
  const tables = clients.map(explore);
  report.examples = tables.map(t => ({ frames: t.length }));
  const result = check(dir, rule, tables);
  report.states = result.states;
  if (result.violation) {
    report.status = "counterexample";
    report.violation = result.violation;
    report.trace = result.trace;
    const { example, at, value, commits } = result.trace.at(-1);
    const order = rule.examples[example - 1];
    report.expected = result.violation === "AtMostOnce" ? 1 :
      result.violation === "AuthorizedLookup" ? order.lookup.request :
      result.violation === "AuthorizedWrite" ? order.write.request :
      result.violation === "HonestConfirmation" ? 1 : [order.confirmed, ...order.unresolved];
    report.actual = ["AtMostOnce", "HonestConfirmation"].includes(result.violation) ? commits : value;
    report.message = result.violation + " failed for example " + example + " at " + at +
      ". Expected " + message(report.expected) + ". Observed " + message(report.actual) +
      ". Path " + report.trace.map(t => t.action).join(" -> ");
  } else {
    for (const [i, client] of clients.entries()) {
      for (const path of ["direct", "recovery"]) {
        const name = "example-" + (i + 1) + "-" + path;
        const w = await witness(client, rule, join(scratch, name), path === "recovery");
        writeFileSync(join(dir, name + ".json"), json(w.evidence));
        report.examples[i][path] = { calls: w.calls, verdict: w.verdict.status, evidence: name + ".json" };
      }
    }
    report.status = "bounded";
  }
} catch (error) {
  report.message = error.message;
  if (error instanceof Mismatch || error.name === "ContractError") {
    report.status = "counterexample";
    report.violation = error.name === "ContractError" ? "RuntimeContract" : "RequestMismatch";
    if (error instanceof Mismatch)
      Object.assign(report, { expected: error.expected, actual: error.actual, trace: error.path });
  }
} finally {
  if (dir) writeFileSync(join(dir, "report.json"), json(report));
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}

const summary = report.message ?? (report.states + " outcome states, " + report.examples.length +
  " examples. Direct and restart witnesses matched in SQLite.");
process.stderr.write((report.name ?? file) + "  " + summary + "\n");
process.stdout.write(JSON.stringify(report) + "\n");
process.exitCode = { bounded: 0, counterexample: 11, invalid: 12, unverified: 13 }[report.status];

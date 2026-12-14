import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compile, requireThat, samples } from "./model/load.mjs";
import { Mismatch, observe, summary } from "./model/observe.mjs";

const [compiler, file, ...args] = process.argv.slice(2);
const report = {
  schema: 1, file, status: "invalid",
  limits: ["Finite concrete examples, time 0 and one outstanding operation. Attempts use ID 1. No timers, cutoffs or deferred messages.",
    "Replies are inputs. No provider, shared queue or liveness is checked."],
};
let out;
try {
  const { values } = parseArgs({ args, options: {
    contract: { type: "string" }, out: { type: "string" }, json: { type: "boolean" },
  } });
  requireThat(values.contract, "gamma observe needs --contract <promises.json>");
  if (values.out) { mkdirSync(values.out); out = values.out; }
  const { bindings, digest } = await compile(compiler, file);
  const service = bindings.gammaEntry?.model;
  requireThat(service, "Expected a keyed task with public views");
  const model = samples(service, values.contract);
  report.inputs = { ...model.inputs, compiled: digest };
  const tables = observe(model);
  if (out) writeFileSync(join(out, "transitions.json"), JSON.stringify(tables, null, 2) + "\n");
  report.clients = summary(tables);
  report.status = "sampled";
} catch (e) {
  report.message = e.message;
  if (e instanceof Mismatch) {
    report.status = "counterexample";
    Object.assign(report, { trace: e.path, expected: e.expected, actual: e.actual });
  }
  process.exitCode = 1;
}
const data = JSON.stringify(report, null, 2);
if (out) writeFileSync(join(out, "report.json"), data + "\n");
if (args.includes("--json")) console.log(data);
else {
  console.log(report.status.toUpperCase(), file, report.message ?? "");
  for (const [i, c] of (report.clients ?? []).entries()) {
    console.log("  Client", i + 1, c.frames, "frames,", c.edges, "decisions,", c.observations.length, "public events");
  }
  for (const event of report.trace ?? []) console.log(" ", event.at, "client", event.caller, event.event);
  if (report.trace) console.log("  Expected", JSON.stringify(report.expected), "\n  Observed", JSON.stringify(report.actual));
  for (const limit of report.limits) console.log(" ", limit);
}

// This opt-in comparison never participates in refine, review or compat.
// Bind both inputs of the structural proof to independent ordinary builds.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { compile, hash, requireThat, same } from "../../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../../compiler/target/release/gamma");
const report = {
  schema: 1, experimental: true, status: "unverified", proven: [],
  scope: "Fresh starts, declared views, terminal tags and payloads, ordered effects, timers, deferral and executable guards.",
  assumptions: [
    "Identical valid inputs, deliveries, attempt IDs and safe clock readings. Trusts the compiler and its proof transformations.",
  ],
  excluded: [
    "Nonterminal tags visible in DurableAcceptance.state, client.get(), runner.getState() and traces.",
    "Saved databases, migrations, direct helper callers, diagnostics, static contracts and external outcomes.",
  ],
};

async function build(file, source) {
  const { bindings, digest } = await compile(gamma, file);
  requireThat(hash(source) === digest, "File changed between comparison and build");
  const machines = Object.entries(bindings).filter(([key, value]) =>
    key.endsWith("Machine") && typeof value?.step === "function" && value?.protocol);
  requireThat(machines.length === 1, "Expected one executable machine");
  const [[key, machine]] = machines;
  requireThat(machine.version === 1, "This experiment accepts v1 machines only");
  const views = Object.keys(bindings[key.slice(0, -"Machine".length) + "Views"] ?? {}).sort();
  requireThat(views.length > 0, "Expected at least one public view");
  return { file, digest, views, terminal: [...machine.terminalTags].sort(), guarded: machine.protocol.guarded };
}

try {
  const files = process.argv.slice(2);
  requireThat(files.length === 2, "Expected probe.mjs BEFORE.gamma AFTER.gamma");
  const run = spawnSync(gamma, ["__projected-plan", ...files], {
    encoding: "utf8", timeout: 20_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  requireThat(run.status === 0 && !run.stderr.trim(), run.stderr.trim() || "No projected proof");
  const plan = JSON.parse(run.stdout);
  const before = await build(files[0], plan.before), after = await build(files[1], plan.after);
  requireThat(same(before.terminal, after.terminal) && same(before.views, after.views)
    && before.guarded === after.guarded, "Public declarations disagree");
  Object.assign(report, {
    before, after, pairs: plan.pairs, commonDigest: hash(plan.common),
    status: "proved", proven: ["freshViewEquivalence"],
  });
} catch (error) {
  report.error = error.message;
  process.exitCode = 2;
}
console.log(JSON.stringify(report, null, 2));

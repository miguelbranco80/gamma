import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTlc, tlcSummary } from "../../../../compiler/tlc.mjs";
import { apps, build } from "./build.mjs";
import { graph, forecasts } from "./graph.mjs";
import { compare } from "./conform.mjs";
import { controls as mutations } from "./controls.mjs";
import { fairness } from "./fairness.mjs";

const root = resolve(import.meta.dirname, "../../../..");
const jar = resolve(process.env.TLC_JAR ?? join(root, "tools/tla2tools.jar"));
const controls = [
  // Each negative control names one required failure. A tool failure cannot pass.
  ["Payout", "fallback", "Settles", "bounded"],
  ["Payout", "silent", "Settles", "temporal"],
  ["Payout", "no-restart", "Settles", "temporal"],
  ["Payout", "forever", "Settles", "temporal"],
  ["Payout", "early", "NoEarlyRecovery", "invariant"],
  ["Deadline", "no-claim", "Live_settles", "bounded"],
  ["Deadline", "no-claim", "Covered", "invariant"],
  ["Parallel", "batch", "Covered", "invariant"],
  ["Proposal", "no-alarm", "Live_settles", "temporal"],
];

function check(dir, name, mode, required, expect) {
  const real = mode === "normal";
  const invariants = ["Consistent", ...(real ? ["NoEarlyRecovery", "Covered", ...(apps[name].invariants ?? [])] :
    expect === "invariant" ? [required] : [])];
  const properties = real ? ["Clears", "Settles", ...(apps[name].properties ?? [])] :
    expect === "invariant" ? [] : [required];
  const cfg = ["SPECIFICATION ManagedSpec", "CHECK_DEADLOCK FALSE", "CONSTANT Mode = " + JSON.stringify(mode),
    ...invariants.map(key => "INVARIANT " + key), ...properties.map(key => "PROPERTY " + key)];
  const file = real ? mode : mode + "-" + required;
  writeFileSync(join(dir, file + ".cfg"), cfg.join("\n") + "\n");
  const result = runTlc(["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-cleanup",
    ...(real ? ["-dump", "dot,actionlabels", "graph.dot"] : []),
    "-config", file + ".cfg", "Managed.tla"], { cwd: dir, encoding: "utf8", timeout: 90000 });
  assert.ifError(result.error);
  const log = result.stdout + result.stderr;
  writeFileSync(join(dir, file + ".log"), log);
  const { states, success } = tlcSummary(log, result.status);
  if (expect === "bounded") assert.ok(success, log);
  else {
    assert.ok(result.status !== 0 && !success && states > 0, log);
    if (expect === "temporal") {
      assert.match(log, /Temporal (properties were|property \w+ was) violated/, log);
      assert.match(log, /Stuttering|Back to state/i, log);
    } else assert.ok(log.includes("Invariant " + required + " is violated"), log);
  }
  if (expect !== "bounded") {
    const last = log.split(/^State \d+: /m).filter(s => s.includes("/\\ state = ")).at(-1);
    assert.ok(last, log);
    const evidence = {
      "silent": ["online = TRUE", "scan = FALSE", "armed = FALSE", "retry = FALSE", 'lost = {"Bank.', 'expired = {"Bank.'],
      "no-restart": ["online = FALSE"],
      "forever": ["faults = TRUE"],
      "early": ["early = TRUE"],
      "no-claim": ['live = {"Api.fetch"}', "scan = FALSE", "armed = FALSE"],
      "batch": ['lastEvent = "Api.fast::Ready"', 'live = {"Api.slow"}', "scan = FALSE"],
      "no-alarm": ["online = TRUE", "scan = FALSE", "armed = TRUE"],
    };
    for (const field of evidence[mode]) assert.ok(last.includes("/\\ " + field), log);
    if (mode === "batch") assert.match(last, /outbox = .*"Api.next"/);
    if (mode === "forever") assert.match(log, /Back to state/i);
  }
  console.log(name, mode, expect, states, [...invariants, ...properties].join(","));
  return { name, mode, states, invariants, properties, result: expect };
}

const dest = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "gamma-composition-"));
if (process.argv[2]) mkdirSync(dest);
try {
  const results = [];
  for (const name of Object.keys(apps)) {
    const dir = join(dest, name);
    mkdirSync(dir);
    const { machine } = await build(name, dir);
    const normal = check(dir, name, "normal", null, "bounded");
    const nodes = graph(join(dir, "graph.dot"), normal.states);
    const predictions = forecasts(nodes);
    const { snapshots, deliveries, observed } = await compare(machine, predictions);
    const controlsSeen = await mutations(dir, machine, predictions);
    writeFileSync(join(dir, "comparison.json"), JSON.stringify({ predictions, observed, controls: controlsSeen }, null, 2) + "\n");
    console.log(name, snapshots, "snapshots,", deliveries, "deliveries, controls", Object.keys(controlsSeen));
    const { minimal } = fairness(dir, name, jar, normal.states);
    results.push({ ...normal, snapshots, deliveries, controls: Object.keys(controlsSeen), minimal });
    for (const [app, mode, claim, expected] of controls) {
      if (name === app) results.push(check(dir, name, mode, claim, expected));
    }
  }
  writeFileSync(join(dest, "results.json"), JSON.stringify(results, null, 2) + "\n");
} finally {
  if (!process.argv[2]) rmSync(dest, { recursive: true, force: true });
}

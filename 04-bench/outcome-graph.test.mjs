// Reachable states alone cannot tell whether the generated relation
// includes a specific ordering. Check both edits in the actual TLC runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { runTlc, tlcSummary } from "../compiler/tlc.mjs";
import { defineOutcome } from "../runtime/src/outcome.ts";
import { config, render } from "../compiler/bin/model/outcome-check.mjs";
import { validateGraph, validateTrace } from "../compiler/bin/model/outcome-graph.mjs";

const jar = resolve(process.env.TLC_JAR ?? join(import.meta.dirname, "../tools/tla2tools.jar"));
const file = new URL("./exp2-payout/intro/payout.outcomes.json", import.meta.url);
const rule = defineOutcome(JSON.parse(readFileSync(file, "utf8")));

// Fix the protocol by hand, independently of the compiler and the sampler.
function client(example, lookup = example.lookup.request) {
  return [
    { kind: "write", value: example.write.request, success: 2, timeout: 3, crash: 3 },
    { kind: "stop", value: example.confirmed },
    { kind: "read", value: lookup, success: 2, missing: 4, timeout: 4 },
    { kind: "wait", value: { tag: "NeedsReview" }, inputs: [{ event: "Recheck", to: 3 }] },
  ];
}

function run(t, source, pass = true) {
  const cwd = mkdtempSync(join(tmpdir(), "gamma-outcome-graph-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "Outcome.tla"), source);
  writeFileSync(join(cwd, "Outcome.cfg"), config);
  const p = runTlc(["-XX:+UseParallelGC", "-Xmx384m", "-cp", jar, "tlc2.TLC", "-workers", "1",
    "-fp", "0", "-seed", "1", "-cleanup", "-dump", "dot,actionlabels", "Outcome.dot",
    "-config", "Outcome.cfg", "Outcome.tla"], { cwd, encoding: "utf8", timeout: 60000 });
  assert.ifError(p.error);
  const log = p.stdout + p.stderr;
  const { success, states } = tlcSummary(log, p.status);
  assert.equal(success, pass, log);
  const dot = readFileSync(join(cwd, "Outcome.dot"), "utf8");
  const labels = dot.split("\n").filter(s => /^-?\d+ \[label=/.test(s)).sort();
  return { dot, log, labels, states };
}

test("same reachable states, two lost opportunities for a late arrival", t => {
  const tables = rule.examples.map(example => client(example));
  const { source, values } = render(rule, tables);
  const frames = { tables, values };
  const full = run(t, source);
  assert.deepEqual(validateGraph(full.dot, full.states, rule, frames),
    { initial: 2, states: 42, transitions: 80, inputs: 12, lateAfterMissing: 2 });
  const edit = source.replace("delayed # 0 /\\ rows'", 'last # "Missing" /\\ delayed # 0 /\\ rows\'');
  assert.notEqual(edit, source);
  const partial = run(t, edit);
  assert.equal(partial.states, full.states);
  assert.deepEqual(partial.labels, full.labels);
  assert.throws(() => validateGraph(partial.dot, partial.states, rule, frames), /omits Missing -> ArriveLate/);
  assert.throws(() => validateGraph(full.dot.replace("style = filled", ""), full.states, rule, frames), /initial orders/);
  const extra = full.dot.replace(/(-?\d+) -> (-?\d+) \[label="Start"/, '$1 -> $1 [label="Start"]\n$&');
  assert.throws(() => validateGraph(extra, full.states, rule, frames), /Unexpected outcome transition/);
});

test("a weakened invariant and a broken counterexample both fail independently", t => {
  const tables = rule.examples.map(ex => client(ex, { id: "wrong" }));
  const { source, values } = render(rule, tables);
  const frames = { tables, values };
  const failure = run(t, source, false);
  assert.match(failure.log, /Invariant AuthorizedLookup is violated/);
  const path = validateTrace(failure.log, "AuthorizedLookup", rule, frames);
  assert.equal(path.at(-1).pc, 3);
  assert.throws(() => validateTrace(failure.log, "AuthorizedWrite", rule, frames), /does not establish/);
  const invented = failure.log.replace('last = "Start"', 'last = "Found"');
  assert.throws(() => validateTrace(invented, "AuthorizedLookup", rule, frames), /Cannot reproduce/);
  const edited = run(t, source.replace(/^AuthorizedLookup == .*$/m, "AuthorizedLookup == TRUE"));
  assert.throws(() => validateGraph(edited.dot, edited.states, rule, frames), /contradicts TLC.*AuthorizedLookup/);
});

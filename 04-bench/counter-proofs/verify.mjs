import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { graph, propose, render } from "./graph.mjs";

const [src, out] = process.argv.slice(2).map(p => resolve(p));
assert.ok(src && out, "expected a PayoutFlow archive and a fresh output directory");
mkdirSync(out);
const local = join(import.meta.dirname, "../../tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const read = f => readFileSync(join(src, f), "utf8");
const save = (file, data) => writeFileSync(join(out, file), data);
const sha = s => createHash("sha256").update(s).digest("hex");
const json = v => JSON.stringify(v, null, 2) + "\n";
const input = {
  dot: read("Control.dot"), tla: read("PayoutFlow.tla"),
  report: JSON.parse(read("report.json")), log: read("tlc.log"),
};
const g = graph(input), proof = propose(g);
save("graph.json", json({ ...g, ...proof }));
const template = readFileSync(join(import.meta.dirname, "Graph.lean.in"), "utf8");
assert.equal(sha(template), "0e7625434111f177ba29811e0db271851cef313b761fe9a6cc03fb4738c6eca3", "review the path theorem");
const code = render(template, g, proof);

function check(name, contents, negative) {
  assert.doesNotMatch(contents, /\b(?:axiom|unsafe|native_decide|sorry|admit|assume)\b/);
  save(name + ".lean", contents);
  const result = spawnSync(lean, ["-DwarningAsError=true", name + ".lean"],
    { cwd: out, encoding: "utf8", timeout: 60_000 });
  assert.ifError(result.error);
  const log = result.stdout + result.stderr;
  save(name + ".log", log);
  if (negative) {
    assert.equal(result.status, 1, log);
    assert.equal(log.match(/error:/g)?.length, 1, log);
    assert.match(log, negative);
  } else {
    assert.equal(result.status, 0, log);
    assert.deepEqual(log.trim().split(/\r?\n/), [
      "'atMostFive' does not depend on any axioms",
      "'reachesFive' does not depend on any axioms",
    ]);
  }
}
check("Graph", code);

// Run the kernel on bad evidence, bypassing the search. A return from
// request five to the preceding state would allow unbounded requests.
const extra = { a: proof.witness.at(-1).id, b: proof.witness.at(-2).id, action: "again" };
const changed = { ...g, edges: [...g.edges, extra] };
assert.throws(() => propose(changed), /sixth payment/);
check("Loop", render(template, changed, proof), /edges\.all valid = true\s+is false/);
check("BrokenPath", code.replace(/selected \d+ rfl(?=\)\n  exact ⟨_)/, "selected " + g.edges.length + " rfl"),
  /type mismatch:[\s\S]*pick edges \d+ = some/);

// Import must reject missing arcs, a hidden replacement and owner data.
const missing = input.dot.replace(/^-?\d+ -> -?\d+ \[label=.*$/m, "");
assert.throws(() => graph({ ...input, dot: missing }), /incomplete control graph/);
const hidden = input.tla.replace(/(ClockAdvancePastSafe ==[\s\S]*?)UNCHANGED <<.*?outbox.*?>>/,
  `$1outbox' = {"Bank.bank_payout"}`);
assert.throws(() => graph({ ...input, tla: hidden }), /ambiguous replacement/);
assert.throws(() => graph({ ...input, report: { ...input.report, policy: "owner" } }),
  { code: "ERR_ASSERTION" });
const report = {
  states: g.vertices.length, edges: g.edges.length, fifthAt: proof.witness.length,
  dot: sha(input.dot), tla: sha(input.tla), source: sha(code),
  proved: ["atMostFive", "reachesFive"], axioms: [],
  rejected: ["loop", "broken path", "missing edge", "pending replacement", "owner graph"],
};
save("report.json", json(report));
console.log("Lean checked all finite payment paths and a fifth request", report);

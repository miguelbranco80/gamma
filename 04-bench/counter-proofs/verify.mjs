import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { graph, propose, render } from "./graph.mjs";
import { decode } from "./counter.mjs";
import { retention } from "./retention.mjs";

const [src, owner, out] = process.argv.slice(2).map(p => resolve(p));
assert.ok(src && owner && out, "expected ordinary and owner PayoutFlow archives and a fresh output directory");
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

function check(name, contents, expected) {
  assert.doesNotMatch(contents, /\b(?:axiom|unsafe|native_decide|sorry|admit|assume)\b/);
  save(name + ".lean", contents);
  const result = spawnSync(lean, ["-DwarningAsError=true", name + ".lean"],
    { cwd: out, encoding: "utf8", timeout: 60_000 });
  assert.ifError(result.error);
  const log = result.stdout + result.stderr;
  save(name + ".log", log);
  if (expected instanceof RegExp) {
    assert.equal(result.status, 1, log);
    assert.equal(log.match(/error:/g)?.length, 1, log);
    assert.match(log, expected);
  } else {
    assert.equal(result.status, 0, log);
    assert.deepEqual(log.trim().split(/\r?\n/), expected);
  }
}
check("Graph", code, [
  "'atMostFive' does not depend on any axioms",
  "'reachesFive' does not depend on any axioms",
]);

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
// The ordinary graph never exercises an increment beyond five. Check the
// exported functions for every natural input, including the unused region.
const arithmetic = readFileSync(join(import.meta.dirname, "Counter.lean.in"), "utf8");
assert.equal(sha(arithmetic), "d9fb69b1433f05c5760866376ab9555f45879d4a61ca011ad868b8889d009fe0", "review the counter theorems");
const tla = readFileSync(join(owner, "PayoutFlow.tla"), "utf8");
const counter = decode(arithmetic, tla);
const standard = "[propext, Quot.sound]";
const classical = "[propext, Classical.choice, Quot.sound]";
const dependencies = {
  increments: standard, guard_correct: classical, issue_correct: standard,
  payout_updates: standard, payout_guards: classical,
};
check("Counter", counter, Object.entries(dependencies).map(([k, v]) => "'" + k + "' depends on axioms: " + v));
const badCap = tla.replace("num_attempts >= 5 THEN 6", "num_attempts >= 5 THEN 5");
check("BadClamp", decode(arithmetic, badCap), /omega could not prove the goal/);
const badGuard = tla.replaceAll("ELSE ~(num_attempts >= 5)", "ELSE ~(num_attempts >= 4)");
check("BadGuard", decode(arithmetic, badGuard), /omega could not prove the goal/);
const badReview = tla.replace("ELSE (num_attempts >= 2)", "ELSE (num_attempts >= 3)");
check("BadReview", decode(arithmetic, badReview), /omega could not prove the goal/);
const badSite = tla.replace("sent_4_Bank_bank_payout + 1", "sent_4_Bank_bank_payout + 2");
assert.throws(() => decode(arithmetic, badSite), /different expressions at equivalent sites/);
const generation = readFileSync(join(import.meta.dirname, "Generation.lean"), "utf8");
assert.equal(sha(generation), "ebb32e0c66a6b86c46784dc5da421f2efb7f88b2d9c9f8fdc4c6723605f69a48", "review progress theorem");
const fairness = ["one_bit", "missed_replacements", "spurious_replacements"];
check("Generation", generation, fairness.map(name => "'" + name + "' does not depend on any axioms"));
// Any number of copies of one operation, independently delayed. Only the
// first issue window comes from the program. No provider is connected.
const limits = readFileSync(join(import.meta.dirname, "Retention.lean.in"), "utf8");
assert.equal(sha(limits), "158037d1def10bc38bf956144a0504021ee5122224cb79178ac5f4db3bb20847", "review recipient theorems");
const ownerReport = readFileSync(join(owner, "report.json"), "utf8");
const r = JSON.parse(ownerReport);
const law = retention(limits, r);
const required = { exact_budget: standard, checked_at_commit: "[propext]",
  payment_budget: standard, payment_cutoff: "[propext]" };
check("Retention", law, Object.entries(required).map(([k, v]) => "'" + k + "' depends on axioms: " + v));
assert.throws(() => retention(limits, { ...r, requestWindows: [] }), /need the verified payment deadline/);
assert.throws(() => retention(limits, { ...r, assumptions: [] }), /review the recipient assumption/);
const later = structuredClone(r);
later.requestWindows[0].durationMs++;
check("LongerWindow", retention(limits, later), /7 \* day = windowMs \+ day\s+is false/);
check("InclusiveSend", law.replace("c.sent < window", "c.sent ≤ window"), /omega could not prove the goal/);
const report = {
  states: g.vertices.length, edges: g.edges.length, fifthAt: proof.witness.length,
  dot: sha(input.dot), tla: sha(input.tla), source: sha(code),
  proved: ["atMostFive", "reachesFive"], axioms: [],
  arithmetic: { ownerTla: sha(tla), source: sha(counter), dependencies },
  generations: { source: sha(generation), proved: fairness, axioms: [] },
  retention: { ownerReport: sha(ownerReport), source: sha(law), dependencies: required,
    windowMs: r.requestWindows[0].durationMs, assumedRetentionMs: 604800000, maxDelayMs: 86400000 },
  rejected: ["absent window", "missing promise", "longer window", "inclusive send", "loop", "broken path", "missing edge", "pending replacement", "owner graph",
    "early saturation", "early stop", "wrong retry decision", "inconsistent counter sites"],
};
save("report.json", json(report));
console.log("Lean checked paths, arithmetic, weak fairness and conditional recipient bounds", report);

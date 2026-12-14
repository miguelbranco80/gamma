import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { execute, examples, proposition } from "./cases.mjs";
import { parseArgs } from "node:util";
import { claims, controls } from "./claims.mjs";

const here = import.meta.dirname;
const gamma = join(here, "../../compiler/bin/gamma");
const local = join(here, "../../tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "gamma-request-proofs-"));
if (values.out) mkdirSync(out);
const text = file => readFileSync(file, "utf8");
const sha = s => createHash("sha256").update(s).digest("hex");
const write = (dir, file, content) => writeFileSync(join(dir, file), content);
const json = value => JSON.stringify(value, null, 2) + "\n";

function run(cmd, args, cwd, log) {
  const result = spawnSync(cmd, args, { cwd, timeout: 30_000, encoding: "utf8" });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  if (log) write(cwd, log, output);
  assert.equal(result.status, 0, output);
  return result.stdout;
}

function source(target) {
  if (target.startsWith("Repository.")) return ["exp5-publish", "indexer.gamma", "protocol.gamma"];
  if (/^(Catalog|Objects)\./.test(target)) return ["exp5-publish", "publish.gamma", "protocol.gamma"];
  return ["exp2-payout", "payout.gamma", "approval.gamma"];
}

const originals = new Map();
async function prove(id, target, control) {
  const dir = join(out, id);
  mkdirSync(dir);
  const [app, program, dependency] = source(target);
  const root = join(here, "..", app);
  const original = text(join(root, program));
  let code = original;
  if (control) {
    assert.equal(code.split(control.before).length, 2, "mutant must change exactly one predicate");
    code = code.replace(control.before, () => control.after);
  }
  write(dir, program, code);
  copyFileSync(join(root, dependency), join(dir, dependency));
  const exported = run(gamma, ["lean", program, "--enforce", target], dir);
  assert.ok(exported.startsWith("-- Request predicates for " + target + "."));
  if (!control) originals.set(target, exported);
  const goals = control ? { [id]: control.admits } : claims[target];
  const names = Object.keys(goals);
  const proof = target === "Repository.apply" && !control
    ? text(join(here, "History.lean.in")) + "\n" + text(join(here, "Publisher.lean.in"))
    : "open Gamma\n" + names.map(name =>
        "theorem " + name + " : " + goals[name] + " := by\n" +
        (control ? "" : "  intros\n") + "  simp [permits]\n").join("\n");
  const checks = names.map(name =>
    "example : " + goals[name] + " := " + name + "\n#print axioms " + name).join("\n\n");
  const file = exported + "\n" + proof + "\n" + checks + "\n";
  write(dir, "Request.lean", file);
  assert.doesNotMatch(file, /\b(sorry|admit|axiom|native_decide|unsafe)\b/);
  const audit = run(lean, ["-DwarningAsError=true", "Request.lean"], dir, "audit.txt").trim().split("\n");
  assert.equal(audit.length, names.length, "expected exactly one audit per named theorem");
  const proofs = names.map((name, i) => {
    const line = audit[i];
    const prefix = "'" + name + "' depends on axioms: [";
    if (line === "'" + name + "' does not depend on any axioms") return { name, axioms: [] };
    assert.ok(line.startsWith(prefix) && line.endsWith("]"), line);
    const axioms = line.slice(prefix.length, -1).split(", ");
    assert.deepEqual(axioms, ["propext"], line);
    return { name, axioms };
  });
  const { bindings } = await compile(gamma, join(dir, program));
  const machine = bindings.payoutFlowMachine ?? bindings.publishMachine ?? bindings.indexerMachine;
  const results = execute(machine.protocol, target);
  const accepted = results.filter(r => r.accepted).length;
  assert.ok(accepted && accepted < results.length, "Need accepted and rejected requests on " + id);
  for (const [name, c] of Object.entries(controls)) {
    if (target !== c.target || (control && name !== id)) continue;
    const match = results.filter(r => proposition(target, r) === c.admits);
    assert.equal(match.length, 1, c.admits);
    assert.equal(match[0].accepted, !!control, name + " disagrees with the concrete Lean theorem");
  }
  const comparison = exported + "\nopen Gamma\n\n" + examples(target, results);
  write(dir, "cases.json", json(results));
  write(dir, "Cases.lean", comparison);
  run(lean, ["-DwarningAsError=true", "Cases.lean"], dir, "comparison.txt");
  console.log("PASS", id, names.join(", "), results.length, "compiled requests");
  return { id, target, source: app + "/" + program, sourceHash: sha(code), proofHash: sha(file), proofs,
    cases: results.length, accepted, casesHash: sha(json(results)), comparisonHash: sha(comparison) };
}

// Pair the changed executable with the original Lean projection. A
// timeout or any error other than refuting these exact rows is a failure.
function crossed() {
  const target = "Repository.apply";
  const before = JSON.parse(text(join(out, target, "cases.json")));
  const after = JSON.parse(text(join(out, "stale_base", "cases.json")));
  assert.equal(before.filter(r => r.accepted).length, after.filter(r => r.accepted).length);
  const goals = after.map(r => examples(target, [r]));
  let file = originals.get(target) + "\nopen Gamma\n\n";
  const lines = [];
  for (const [i, row] of after.entries()) {
    assert.equal(proposition(target, row), proposition(target, before[i]));
    if (row.accepted !== before[i].accepted) lines.push(file.split("\n").length + 2);
    file += goals[i] + "\n";
  }
  assert.equal(lines.length, 6);
  write(out, "Crossed.lean", file);
  const proc = spawnSync(lean, ["-DwarningAsError=true", "Crossed.lean"],
    { cwd: out, timeout: 30_000, encoding: "utf8" });
  assert.ifError(proc.error);
  const log = proc.stdout + proc.stderr;
  write(out, "crossed.txt", log);
  assert.equal(proc.status, 1, log);
  const errors = [...log.matchAll(/^Crossed\.lean:(\d+):\d+: error: tactic 'decide' proved that the proposition$/gm)];
  assert.deepEqual(errors.map(m => Number(m[1])), lines, log);
  assert.equal(log.match(/^is false$/gm)?.length, lines.length, log);
  assert.equal(log.match(/error:/g)?.length, lines.length, log);
  return { lines, hash: sha(file), logHash: sha(log) };
}

const evidence = { checked: [], controls: [], ok: false };
try {
  evidence.lean = run(lean, ["--version"], here).trim();
  assert.match(evidence.lean, /version 4\.22\.0\b/);
  evidence.claims = sha(text(join(here, "claims.mjs")));
  evidence.cases = sha(text(join(here, "cases.mjs")));
  evidence.history = sha(text(join(here, "History.lean.in")));
  for (const target of Object.keys(claims)) evidence.checked.push(await prove(target, target));
  // Prove the concrete wrong request is refused first, then that the
  // changed rule admits exactly the same request.
  for (const [name, control] of Object.entries(controls)) {
    const dir = join(out, control.target);
    const original = originals.get(control.target);
    assert.ok(original);
    const rejected = "reject_" + name;
    const theorem = "theorem " + rejected + " : ¬ (" + control.admits + ") := by\n  simp [permits]\n";
    const test = original +
      "\nopen Gamma\n" + theorem + "#print axioms " + rejected + "\n";
    assert.doesNotMatch(test, /\b(sorry|admit|axiom|native_decide|unsafe)\b/);
    write(dir, name + ".lean", test);
    const audit = run(lean, ["-DwarningAsError=true", name + ".lean"], dir, name + ".txt").trim();
    assert.ok(audit === "'" + rejected + "' depends on axioms: [propext]" ||
      audit === "'" + rejected + "' does not depend on any axioms", audit);
    evidence.controls.push({ ...await prove(name, control.target, control), rejected, rejectionHash: sha(test) });
  }
  evidence.crossed = crossed();
  console.log("PASS original Lean versus altered executable", evidence.crossed.lines.length, "disagreements");
  evidence.ok = true;
} finally {
  write(out, "report.json", json(evidence));
  console.log("Results in", out);
}

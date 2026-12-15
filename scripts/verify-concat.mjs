// The reviewed Pi equation has two specific inputs. Check the *statements*
// emitted for Lean against the raw origins, without the compiler's emitter
// or its normalization. A proof of a different equation must not pass.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const hash = text => createHash("sha256").update(text).digest("hex");
const key = "Tools.review::Checked";
const symbols = [["input", key, "first"], ["input", key, "second"]];
const recipe = "(.cat (.text [97,102,116,101,114,58]) (.cat (.input 0) (.cat (.text [44]) (.input 1))))";
const templatePin = "a8beda5b8f4194eb74f43d1a733153b5588e40b03f338579a09cf5f65fb27d3b";

function word(term) {
  const [tag, a, b] = term;
  if (tag === "+") return "(.cat " + word(a) + " " + word(b) + ")";
  if (tag === "lit") {
    const codes = a.split("").map(ch => ch.charCodeAt(0));
    return "(.text [" + codes + "])";
  }
  assert.ok(b === "first" || b === "second");
  assert.deepEqual(term, ["input", key, b]);
  return b === "first" ? "(.input 0)" : "(.input 1)";
}

export function auditPiProof(dir, result, origins) {
  const template = readFileSync(new URL("../compiler/bin/model/Concat.lean.in", import.meta.url), "utf8");
  assert.equal(hash(template), templatePin);
  let source = template;
  const goals = [];
  for (const op of ["Tools.finish", "Tools.receipt"]) {
    const sites = origins.filter(o => o.op === op);
    assert.ok(sites.length > 0, "Need actual " + op + " sites");
    for (const { line, terms } of sites) {
      const goal = "site_" + (goals.length + 1);
      goals.push({ name: "approved", goal, line, op, field: "text" });
      source += `
theorem ${goal} (rho : Nat → List Nat) :
    evaluate rho ${word(terms.text)} =
    evaluate rho ${recipe} := by
  apply agree
  rfl

#print axioms ${goal}
`;
    }
  }
  const log = readFileSync(join(dir, "Concat.log"), "utf8");
  const proof = readFileSync(join(dir, "Concat.lean"), "utf8");
  assert.doesNotMatch(proof, /\b(axiom|unsafe|sorry|admit|native_decide|assume)\b/);
  assert.equal(source, proof);
  assert.deepEqual(log.trim().split(/\r?\n/), ["agree", ...goals.map(g => g.goal)]
    .map(name => "'" + name + "' does not depend on any axioms"));
  assert.match(result.lean.tool, /^Lean \(version 4\.22\.0,/);
  assert.deepEqual(result.lean, {
    required: ["LeanConcat_approved"], symbols, goals, axioms: [], tool: result.lean.tool,
    template: templatePin, source: hash(proof), log: hash(log),
  });
}

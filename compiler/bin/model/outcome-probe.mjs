// A failed proof can be useful without being a counterexample. Search for
// a separate, replayable *hypothetical* order. Never admit a real operation,
// weaken an obligation, or replace the original verification result here.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineOutcome } from "../../../runtime/src/outcome.ts";
import { context, explore } from "./outcome-client.mjs";
import { check } from "./outcome-check.mjs";

const reference = s => s.startsWith("$") && !s.startsWith("$$");
function slot(order, path) {
  const keys = path.slice(1).split(".");
  const key = keys.pop();
  const parent = keys.reduce((value, field) => value[field], order);
  return { parent, key, value: parent[key] };
}

// Try sharing a value before trying empty strings, separators and Unicode.
// All references were validated as strings by defineOutcome, and every new
// synthetic order must pass that independent validation again.
function* orders(spec, name) {
  const base = spec.examples[0];
  const paths = [...new Set(spec.concat[name].filter(reference))];
  const seen = new Set();
  for (const dest of paths) {
    const old = slot(base, dest).value;
    for (const value of [...paths.map(path => slot(base, path).value), "", ",", "λ"]) {
      if (old === value || seen.has(JSON.stringify([dest, value]))) continue;
      seen.add(JSON.stringify([dest, value]));
      const sample = structuredClone(base);
      const { parent, key } = slot(sample, dest);
      parent[key] = value;
      for (const [field, parts] of Object.entries(spec.concat)) {
        sample.values[field] = parts.map(part => reference(part) ? slot(sample, part).value :
          part.startsWith("$$") ? part.slice(1) : part).join("");
      }
      yield { sample, dest, value };
    }
  }
}

export function diagnose(dir, spec, bindings, equation) {
  const { name, op, field } = equation;
  const counts = { tried: 0, executed: 0 };
  const command = op === spec.write.op ? "write" : "lookup";
  for (const { sample, dest, value } of orders(spec, name)) {
    if (counts.tried === 12) break;
    counts.tried++;
    const hypothesis = { ...spec, examples: [sample] };
    let rule, table;
    try {
      rule = defineOutcome(hypothesis);
      table = explore(context(bindings, rule, rule.examples[0]));
    } catch {
      // A generated value can violate a refinement or change the setup.
      // An unsupported execution cannot establish a discrepancy.
      continue;
    }
    counts.executed++;
    const expected = rule.examples[0][command].request[field];
    if (!table.some(node => node.op === op && node.value[field] !== expected)) continue;
    // An isolated frame can be infeasible in the recipient product. Ask TLC
    // to reach the mismatch, then require the independent trace replay.
    const folder = join(dir, "probe");
    mkdirSync(folder);
    writeFileSync(join(folder, "owner.json"), JSON.stringify(hypothesis, null, 2) + "\n");
    const result = check(folder, rule, [table]);
    const last = result.trace?.at(-1);
    if (result.violation !== (command === "write" ? "AuthorizedWrite" : "AuthorizedLookup") ||
        last?.operation !== op || last.value[field] === expected) return counts;
    return { ...counts, hypothetical: { owner: "probe/owner.json", changed: dest, value,
      op, field, expected, actual: last.value[field], violation: result.violation, trace: result.trace } };
  }
  return counts;
}

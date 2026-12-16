// Record failed scalar comparisons only while generating samples. No
// application code or generated branch receives a different answer.
import { sameValue as equal } from "../../../runtime/src/index.ts";
let comparisons;
export function sameValue(a, b) {
  const result = equal(a, b);
  if (!result && comparisons && comparisons.size < 32 &&
      typeof a === typeof b && (typeof a === "string" || typeof a === "number")) {
    if (!comparisons.has(a)) comparisons.set(a, new Set());
    if (!comparisons.has(b)) comparisons.set(b, new Set());
    comparisons.get(a).add(b);
    comparisons.get(b).add(a);
  }
  return result;
}

// Try one substitution at a time, including nested event fields. Never
// rewrite the request key, event kind, attempt, clock or queue metadata.
export function* alternatives(value, pairs, skip) {
  if (!value || typeof value !== "object") {
    yield* pairs.get(value) ?? [];
    return;
  }
  for (const [name, old] of Object.entries(value)) {
    if (name === skip || name === "tag") continue;
    for (const replacement of alternatives(old, pairs)) {
      const copy = Array.isArray(value) ? [...value] : { ...value };
      copy[name] = replacement;
      yield copy;
    }
  }
}

export function inspect(decide) {
  const pairs = new Map();
  const prior = comparisons;
  comparisons = pairs;
  try { return { result: decide(), pairs }; }
  finally { comparisons = prior; }
}

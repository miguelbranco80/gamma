// Record failed scalar comparisons only while generating samples. No
// application code or generated branch receives a different answer.
import { arithmetic as calculate, sameValue as equal } from "../../../runtime/src/index.ts";
let comparisons, expressions;

// Leave generated arithmetic and failures intact. Try to make a later
// failed equality true by changing one scalar, holding the other fixed.
// Matching by value can conflate unrelated inputs. These are hints only.
export function arithmetic(op, a, b) {
  const result = calculate(op, a, b);
  if (expressions && expressions.length < 32) expressions.push({ result, op, a, b });
  return result;
}

function inverse(pairs, steps) {
  let remaining = 64;
  function hint(from, to) {
    const value = typeof to === "bigint" ? Number(to) : to;
    if (value === from || (typeof value === "number" && !Number.isSafeInteger(value))) return;
    if (!pairs.has(from)) pairs.set(from, new Set());
    pairs.get(from).add(value);
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    const { result, op, a, b } = steps[i];
    if (!pairs.has(result)) continue;
    for (const want of [...pairs.get(result)]) {
      if (remaining-- <= 0) return;
      if (typeof result === "string") {
        if (want.endsWith(b)) hint(a, want.slice(0, want.length - b.length));
        if (want.startsWith(a)) hint(b, want.slice(a.length));
        continue;
      }
      const x = BigInt(a), y = BigInt(b), z = BigInt(want);
      switch (op) {
        case "+": hint(a, z - y); hint(b, z - x); break;
        case "-": hint(a, z + y); hint(b, x - z); break;
        case "*":
          if (y && z % y === 0n) hint(a, z / y);
          if (x && z % x === 0n) hint(b, z / x);
          break;
        case "/": {
          // Truncation has many preimages. Try one exact multiple and
          // one possible denominator. Never suggest division by zero.
          hint(a, z * y);
          const denominator = z ? x / z : 0n;
          if (denominator && x / denominator === z) hint(b, denominator);
          break;
        }
      }
    }
  }
}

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
  const prior = comparisons, old = expressions;
  comparisons = pairs;
  expressions = [];
  try {
    const result = decide();
    if (pairs.size) inverse(pairs, expressions);
    return { result, pairs };
  } finally {
    comparisons = prior;
    expressions = old;
  }
}

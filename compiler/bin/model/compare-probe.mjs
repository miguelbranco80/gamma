// During exploration only, record scalar equalities that evaluated false.
// Generated code receives the real Boolean. Recheck every reported change
// with a fresh build importing compare-runtime directly, without this probe.
export * from "./compare-runtime.mjs";
import { sameValue as equal } from "./compare-runtime.mjs";
import { accepts } from "./sample-values.mjs";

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
function* alternatives(value, pairs, skip) {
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

function probe(pair, input, decide, suggest) {
  const pairs = new Map();
  comparisons = pairs;
  let result;
  try { result = decide(); }
  finally { comparisons = undefined; }
  const { init, event } = input;
  if (result.change || !pairs.size || event?.timerId || /::(Expired|UncertainCrash)$/.test(event?.kind)) return result;
  for (const data of alternatives(init ?? event.payload, pairs, init && pair[0].key)) {
    const candidate = init ? { ...input, init: data } : { ...input, event: { ...event, payload: data } };
    if (pair.some(({ machine: { protocol } }) => accepts(() =>
      init ? protocol.arguments(data) : protocol.event(candidate.event))) && !suggest(candidate)) break;
  }
  return result;
}

export function* candidates(pair, seeds, limit) {
  const seen = new Set();
  for (const seed of seeds) {
    const queue = [seed];
    for (const [index, input] of queue.entries()) {
      const key = JSON.stringify(input);
      if (seen.has(key)) continue;
      seen.add(key);
      yield {
        input, extra: index > 0,
        execute(decide) {
          if (queue.length > limit) return decide();
          return probe(pair, input, decide, extra => {
            if (!seen.has(JSON.stringify(extra))) queue.push(extra);
            return queue.length <= limit;
          });
        },
      };
    }
  }
}

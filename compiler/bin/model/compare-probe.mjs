// During exploration only, record scalar equalities that evaluated false.
// Generated code receives the real Boolean. Recheck every reported change
// with a fresh build importing compare-runtime directly, without this probe.
export * from "./compare-runtime.mjs";
export { sameValue } from "./value-probe.mjs";
import { inspect, alternatives } from "./value-probe.mjs";
import { accepts } from "./sample-values.mjs";

function probe(pair, input, decide, suggest) {
  const { result, pairs } = inspect(decide);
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

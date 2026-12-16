// During exploration only, record scalar equalities that evaluated false.
// Generated code receives the real Boolean. Recheck every reported change
// with a fresh build importing the ordinary comparison runtime, without this probe.
export * from "./compare-runtime.mjs";
export { arithmetic, sameValue } from "./value-probe.mjs";
import { inspect, alternatives } from "./value-probe.mjs";
import { accepts } from "./sample-values.mjs";
import { wireKey } from "./load.mjs";

export const fromRunner = event => event?.timerId !== undefined || /::(Expired|UncertainCrash)$/.test(event?.kind);

// Ordinary record samples vary one field at a time. For a joint input
// try all Boolean tuples on one typed payload per attempt. Only the
// field names come from the graph. The protocol still validates each event.
export function* replyCombinations(seeds, fieldsFor) {
  const tried = new Set();
  for (const input of seeds) {
    yield input;
    const event = input.event;
    if (!event?.attemptId || fromRunner(event)) continue;
    const fields = fieldsFor(event.kind);
    if (!fields || fields.length < 2 || fields.length > 4) continue;
    const keys = fields.map(wireKey);
    if (!keys.every(key => typeof event.payload?.[key] === "boolean")) continue;
    const id = event.kind + "#" + event.attemptId;
    if (tried.has(id)) continue;
    tried.add(id);
    for (let bits = 0; bits < 2 ** keys.length; bits++) {
      const payload = { ...event.payload };
      keys.forEach((key, i) => { payload[key] = !!(bits & (1 << i)); });
      yield { ...input, event: { ...event, payload } };
    }
  }
}

// Only edit typed data. Never touch keys, tags, attempts, claim
// generations, scheduled times or payloads manufactured by the runner.
export function* substitutions(pair, input, pairs) {
  const { init, event } = input;
  if (fromRunner(event)) return;
  for (const data of alternatives(init ?? event.payload, pairs, init && pair[0].key)) {
    const candidate = init ? { ...input, init: data } : { ...input, event: { ...event, payload: data } };
    if (pair.some(({ machine: { protocol } }) => accepts(() =>
      init ? protocol.arguments(data) : protocol.event(candidate.event)))) yield candidate;
  }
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
        execute(decide, observe) {
          if (queue.length > limit && !observe) return decide();
          const { result, pairs } = inspect(decide);
          if (result.change || !pairs.size) return result;
          observe?.(pairs);
          if (queue.length <= limit) {
            for (const extra of substitutions(pair, input, pairs)) {
              if (!seen.has(JSON.stringify(extra))) queue.push(extra);
              if (queue.length > limit) break;
            }
          }
          return result;
        },
      };
    }
  }
}

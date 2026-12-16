// A comparison performed on Ready may test a parcel submitted at start.
// Reuse the actual compared value as a hint, never as evidence. Edit one
// earlier scalar in a real trace. No recursive edits to a revised trace.
import { sameValue } from "../../../runtime/src/index.ts";
import { fromRunner, substitutions } from "./compare-probe.mjs";
import { actions } from "./decision-model.mjs";

// Ignore proposed values the caller or a reply already supplied in this
// trace. Ordinary mismatched receipts would otherwise fill the budget.
// A new value may be a literal, a helper result or some other computation.
function fresh(trace, pairs) {
  const supplied = new Set();
  function collect(value) {
    if (value && typeof value === "object") Object.values(value).forEach(collect);
    else supplied.add(value);
  }
  for (const { init, event } of trace) if (!fromRunner(event)) collect(init ?? event.payload);
  const hints = new Map();
  for (const [value, alternatives] of pairs) {
    if (!supplied.has(value)) continue;
    const unseen = [...alternatives].filter(v => !supplied.has(v));
    if (unseen.length) hints.set(value, unseen);
  }
  return hints;
}

export function revisions(pair, bounds, truncated) {
  // Keep the earliest suggestions, but reserve one for each distinct
  // source and trigger while there is room. Repeated attempts to satisfy
  // one comparison must not crowd out a later handler.
  const limit = bounds.revisits;
  const first = new Map(), traces = new Map();
  let clipped = false;

  function observe(trace, input, pairs) {
    const original = [...trace, input];
    const hints = fresh(original, pairs);
    if (!hints.size) return;
    for (let i = trace.length - 1; i >= 0; i--) {
      const channel = JSON.stringify([trace[i].event?.kind, input.event.kind]);
      if (clipped && first.has(channel)) continue;
      for (const alternative of substitutions(pair, trace[i], hints)) {
        const proposed = original.slice();
        proposed[i] = alternative;
        const key = JSON.stringify(proposed);
        if (traces.has(key)) continue;
        const candidate = { trace: proposed, editedInput: i };
        if (!first.has(channel) && first.size < limit) first.set(channel, [key, candidate]);
        if (traces.size < limit) traces.set(key, candidate);
        else {
          truncated.add("revisits");
          clipped = true;
          if (first.size === limit) return;
          break;
        }
      }
    }
  }

  return {
    get traces() {
      if (!clipped) return traces.values();
      const selected = new Map(first.values());
      for (const [key, value] of traces) {
        if (selected.size === limit) break;
        selected.set(key, value);
      }
      return selected.values();
    },
    observe(trace, input) {
      if (clipped && first.size === limit) return;
      if (bounds.probes && trace.length) return pairs => observe(trace, input, pairs);
    },
  };
}

// A new parcel can change the requested operation, deadline or wait.
// Rebuild legal schedules from the new frames. Synthetic caller and answer
// payloads can be arbitrary admitted values, as in current-input probing.
// The runner's own timing, recovery and correlation data must match exactly.
function available(pair, frames, input, bounds) {
  const { event } = input;
  if (!event) return true;
  const fixed = fromRunner(event);
  for (const seed of actions(pair, frames, bounds, new Set())) {
    if (seed.atMs !== input.atMs || seed.event.kind !== event.kind) continue;
    if (fixed) {
      if (sameValue(seed.event, event)) return true;
      continue;
    }
    if (sameValue({ ...seed.event, payload: undefined }, { ...event, payload: undefined })) return true;
  }
  return false;
}

// Each changed trace begins with a fresh run, even when the edit occurred
// many events later. A different decision may be visible before the point
// where the hint arose. Truncate the witness at the first such difference.
export function revisit(pair, bounds, trace, execute) {
  let frames = [];
  for (const [index, input] of trace.entries()) {
    if (!available(pair, frames, input, bounds)) return { unavailable: true };
    const next = execute(frames, input, index);
    if (next.change) return { change: next.change, trace: trace.slice(0, index + 1) };
    if (next.blocked) return { blocked: true };
    if (next.done) return { unavailable: index + 1 < trace.length };
    frames = next.frames;
  }
  return {};
}

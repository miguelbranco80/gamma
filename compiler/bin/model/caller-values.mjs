// Changing one field on an example with an ineligible score or a repeated
// identity may never reach a decision. Try combinations of small scalar
// records, with both fresh and previously observed values for each field.
// These values are candidates only. The actual protocol checks every event.
import { accepts, distinct } from "./sample-values.mjs";
import { starts } from "./decision-model.mjs";

const caps = { values: 16, fields: 4, perEvent: 192, depth: 3, decisions: 6000 };

function underlying(p, type) {
  for (let n = 0; n < 16; n++) {
    if (typeof type === "string" && Object.hasOwn(p.layout.types, type)) type = p.layout.types[type];
    else if (Array.isArray(type) && type[0] === "refined") type = type[1];
    else return type;
  }
}

function record(p, kind) {
  const t = underlying(p, p.layout.events[kind]);
  if (t === null) return [];
  if (!Array.isArray(t) || t[0] !== "record") return;
  const fields = Object.entries(t[1]).map(([key, type]) => [key, underlying(p, type)]);
  if (fields.length > caps.fields || fields.some(([, t]) => !["Int", "Nat", "Bool", "String"].includes(t))) return;
  return fields;
}

function values(key, type, prior, hints, gaps) {
  function clipped(xs) {
    const choices = distinct(xs);
    if (choices.length > caps.values) gaps.add("values");
    return choices.slice(0, caps.values);
  }
  if (type === "Bool") return [true, false];
  if (type === "String") {
    const seen = prior.filter(v => typeof v === "string");
    let i = 1;
    while (seen.includes(key + "-" + i)) i++;
    return clipped([key + "-" + i, ...seen, "", ...hints.strings]);
  }
  return clipped([1, 0, ...prior.filter(Number.isSafeInteger), ...hints.integers, 2, -1, 100]
    .filter(x => type === "Int" || x >= 0));
}

function* records(fields, domains, index = 0, data = []) {
  if (index === fields.length) {
    yield Object.fromEntries(data);
    return;
  }
  for (const v of domains[index]) yield* records(fields, domains, index + 1, [...data, [fields[index][0], v]]);
}

function* events(pair, frames, gaps) {
  const prior = frames.flatMap(({ state, context }) => [
    ...Object.values(context), ...(state.value && typeof state.value === "object" ? Object.values(state.value) : [state.value]),
  ]);
  for (const kind of pair[0].machine.inputs.events) {
    const sources = pair.map((p, i) => p.machine.source.states[frames[i].state.tag]);
    if (!sources.some(s => Object.hasOwn(s.on, kind)) || sources.some(s => s.defer.includes(kind))) continue;
    const seen = new Set();
    for (const p of pair) {
      const fields = record(p, kind);
      if (!fields) continue;
      const domains = fields.map(([k, t]) => values(k, t, prior, p.hints, gaps));
      for (const payload of records(fields, domains)) {
        const event = p.layout.events[kind] === null ? { kind } : { kind, payload };
        const key = JSON.stringify(event);
        if (seen.has(key)) continue;
        if (seen.size >= caps.perEvent) { gaps.add("perEvent"); break; }
        seen.add(key);
        if (pair.some(p => accepts(() => p.machine.protocol.event(event)))) yield { atMs: 0, event };
      }
    }
  }
}

// The original exploration runs first. A separate bounded pass only
// follows immediate callers up to the first external request. The caller
// supplies the actual decision procedure and can stop on an observation.
export function callerCombinations(pair, bounds, limit, decide) {
  const kinds = [...pair[0].machine.inputs.events];
  if (!kinds.some(kind => pair.some(p => record(p, kind)?.length >= 2))) return;
  const gaps = new Set(), seen = new Set();
  const summary = { caps, tried: 0, rejected: 0, stops: [], gaps: [] };
  const cap = Math.min(limit, caps.decisions), depth = Math.min(bounds.depth, caps.depth);
  const queue = [{ frames: [], trace: [] }];
  for (const row of queue) {
    const { frames, trace } = row;
    const inputs = trace.length ? events(pair, frames, gaps) : starts(pair, bounds);
    for (const input of inputs) {
      if (summary.tried >= cap) {
        gaps.add(limit <= caps.decisions ? "limit" : "decisions");
        summary.gaps = [...gaps];
        return { summary };
      }
      summary.tried++;
      const prefix = [...trace, input];
      const result = decide(row, input, prefix);
      if (result.change) return { summary: { ...summary, gaps: [...gaps] }, change: result.change, trace: prefix };
      if (result.blocked) { summary.rejected++; continue; }
      if (result.done) {
        const tag = result.frames[0].state.tag;
        if (!summary.stops.includes(tag)) summary.stops.push(tag);
        continue;
      }
      if (result.frames.some(f => f.pending.length || f.waiting || f.deferred.length)) continue;
      const key = JSON.stringify(result.frames);
      if (seen.has(key)) continue;
      seen.add(key);
      if (trace.length >= depth) { gaps.add("depth"); continue; }
      queue.push({ ...result, trace: prefix });
      // Keep a single admitted starting point. Do not use a changed
      // launch or service key to complete a partially explored prefix.
      if (input.init) break;
    }
  }
  summary.gaps = [...gaps];
  return { summary };
}

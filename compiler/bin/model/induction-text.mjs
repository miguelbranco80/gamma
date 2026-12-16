// Keep the new property separate from a concrete change or a sampled path.
// In particular, losing a proof need not mean that the property is false.
const stateField = k => k === "saved" || k.startsWith("saved.");
const label = k => typeof k === "string" ? k.replace(/^saved\./, "") : k;
const list = tags => tags.length < 2 ? tags.join("") : tags.slice(0, -1).join(", ") + " and " + tags.at(-1);

function describe(f) {
  const op = { "==": "equals", "!=": "differs from", "<=": "is at most", ">=": "is at least" }[f.op];
  return label(f.a) + " " + op + " " + label(f.b);
}

function messages(r) {
  const lines = [];
  const missing = r.states.filter(s => s.excluded).map(s => s.tag);
  if (missing.length) lines.push("No fresh path reaches " + list(missing.slice(0, 5)) + ".");
  const single = [];
  for (const { operation, counters, upperBound, withSingleReply } of r.requests) {
    if (withSingleReply) lines.push(operation + " queues at most " + withSingleReply.upperBound +
      " per instance if at most one reply is handled per " + withSingleReply.trigger + " request.");
    const direct = counters.filter(c => c.shift === 0);
    if (upperBound === 0) lines.push("No fresh path queues " + operation + ".");
    if (upperBound === 1) single.push(operation);
    if (upperBound > 1) lines.push("At most " + upperBound + " requests to " + operation + " per instance.");
    for (const [field, group] of Map.groupBy(direct, c => c.field)) {
      lines.push("In " + list(group.map(c => c.state)) + ", " + label(field) + " equals the number of " + operation + " requests queued.");
    }
  }
  const groups = new Map();
  for (const s of r.states) {
    const facts = s.facts.filter(f => stateField(f.a));
    if (!facts.length) continue;
    const text = facts.slice(0, 4).map(describe).join(", ") + (facts.length > 4 ? ", …" : "");
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(s.tag);
  }
  for (const [text, tags] of groups) lines.push("In " + list(tags) + ", " + text + ".");
  if (single.length) lines.push("At most one request each to " + list(single) + " per instance.");
  return lines;
}

export function printInduction(r, log = console.log) {
  if (!r) return;
  if (r.status !== "proved") { log("  Source induction unavailable.", r.error ?? ""); return; }
  const lines = messages(r);
  if (!lines.length) return;
  log("  Proved on successful steps from a fresh start, using Z3");
  for (const l of lines.slice(0, 5)) log("    " + l);
  if (lines.length > 5) log("    More proved facts in --json.");
}

export function inductionChanges(old, next) {
  if (old?.status !== "proved" || next?.status !== "proved") return [];
  const changes = [];
  for (const previous of old.states) {
    const current = next.states.find(s => s.tag === previous.tag);
    if (!current || current.excluded || previous.excluded) continue;
    for (const f of previous.facts) {
      if (!stateField(f.a) && !(f.op === "==" && f.shift === 0)) continue;
      const kept = current.facts.some(g => g.a === f.a && g.op === f.op &&
        (g.b === f.b && g.shift === f.shift ||
        Number.isSafeInteger(f.b) && Number.isSafeInteger(g.b) && (f.op === "<=" && g.b < f.b || f.op === ">=" && g.b > f.b)));
      if (!kept) changes.push({ kind: "induction", basis: "source", subject: current.tag, fact: f,
        text: "No longer proved that " + describe(f) });
    }
  }
  return changes;
}

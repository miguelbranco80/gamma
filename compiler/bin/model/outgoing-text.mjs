// Keep proof loss separate from evidence of a changed execution.
import { same } from "./load.mjs";

const subject = row => row.scope === "operation" ? row.operation :
  (row.from ? row.from + " on " + row.event : "init") + " → " + row.operation;
const side = (k, event) => k === "input" ? event + ".payload" : k.replace(/^input\./, () => event + ".");
const lhs = (f, event) => side(f.a, event) + (f.plus ? " + " + side(f.plus, event) : "");

function rhs(f, event) {
  let text = side(f.b, event);
  if (f.shift) text += (f.shift < 0 ? " − " : " + ") + Math.abs(f.shift);
  if (f.factor) text += " × " + f.factor;
  if (f.divisor) text += " / " + f.divisor + " (toward zero)";
  return text;
}

const show = (f, event) => lhs(f,event) + " = " + rhs(f,event);
const weight = f => (f.plus || f.divisor || f.factor ? 10 : f.shift ? 5 : 0) +
  (f.b.startsWith("start.") ? 2 : f.b.startsWith("input") ? 3 : 0);

export function outgoingMessages(outgoing) {
  const messages = new Map();
  for (const row of outgoing?.rows ?? []) {
    const groups = Map.groupBy(row.facts, f => lhs(f, row.event));
    for (const [left, facts] of groups) {
      const sorted = facts.toSorted((a,b) => weight(b) - weight(a));
      let text = left + " = " + rhs(sorted[0], row.event);
      for (const f of sorted.slice(1)) {
        const next = rhs(f, row.event);
        if (f.b.startsWith("sent.") || text.length + next.length > 75) continue;
        text += " = " + next;
      }
      const rank = weight(sorted[0]) + (row.kind === "write" ? 4 : 0) + Number(sorted.length > 1);
      const id = row.scope === "operation" ? text : subject(row) + " " + text;
      if (!messages.has(id)) messages.set(id, { rank, text, subjects: [] });
      const message = messages.get(id);
      message.rank = Math.max(message.rank, rank);
      message.subjects.push(subject(row));
    }
  }
  return [...messages.values()].toSorted((a,b) => b.rank - a.rank)
    .map(m => m.subjects.join(", ") + " · " + m.text);
}

export function outgoingChanges(before, after) {
  if (before?.status !== "analyzed" || after?.status !== "analyzed") return [];
  const changes = [];
  for (const row of before.rows) {
    const matches = r => row.operation === r.operation && (row.scope === "operation" || row.from === r.from && row.event === r.event);
    const current = after.contexts.filter(matches);
    if (!current.length) continue;
    const lines = [...new Set(current.flatMap(r => r.lines))].sort((a,b) => a - b);
    // A stronger, operation-wide proof still covers an earlier handler.
    const now = after.rows.filter(r => r.operation === row.operation &&
      (r.scope === "operation" || row.scope === "handler" && matches(r))).flatMap(r => r.facts);
    for (const f of row.facts) {
      if (now.some(g => same(g,f))) continue;
      const replacement = now.find(g => g.a === f.a && g.plus === f.plus && g.b === f.b) ??
        now.find(g => g.a === f.a && g.plus === f.plus);
      const suffix = replacement ? ". Proved " + show(replacement, row.event) : "";
      changes.push({ kind: "outgoing", basis: "source", subject: subject(row), lines, fact: f, replacement,
        text: "Lost proof of " + show(f, row.event) + suffix });
    }
  }
  return changes;
}

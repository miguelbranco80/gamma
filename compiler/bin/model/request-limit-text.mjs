// Prefer the exact arithmetic already shown by outgoing. Keep all the
// individual inequalities in JSON, even when the summary would repeat it.
function repeated(row, fact, equations) {
  return fact.event === undefined && fact.source && equations.some(e =>
    e.b === fact.source && (e.a === row.field || e.plus === row.field));
}

function bound({ event, source, shift }) {
  const base = event ? "last handled " + source.replace(/^input(?=\.|$)/, () => event) : source;
  return base + (shift ? (shift < 0 ? " − " : " + ") + Math.abs(shift) : "");
}

function describe(field, facts) {
  const parts = [];
  for (const f of facts) if (f.op === "multipleOf") parts.push("multiple of " + f.factor);
  const rank = f => f.event ? 1 : 0;
  const bounds = facts.filter(f => f.source).sort((a,b) => rank(a) - rank(b));
  const lower = bounds.find(f => f.op === ">="), upper = bounds.find(f => f.op === "<=");
  if (lower && upper) {
    parts.unshift(bound(lower) + " ≤ " + field + " ≤ " + bound(upper));
  } else parts.unshift(field);
  for (const f of bounds) {
    if (lower && upper && (f === lower || f === upper)) continue;
    parts.push((f.op === "<=" ? "≤ " : "≥ ") + bound(f));
  }
  return parts.join(" · ");
}

export function requestLimitMessages(result, outgoing) {
  const lines = [];
  for (const row of result?.rows ?? []) {
    const equations = (outgoing?.rows ?? []).filter(e => e.operation === row.operation &&
      e.scope === "operation").flatMap(e => e.facts);
    const remaining = row.facts.filter(f => !repeated(row,f,equations));
    if (remaining.length) lines.push(row.operation + " · " + describe(row.field,remaining));
  }
  return lines;
}

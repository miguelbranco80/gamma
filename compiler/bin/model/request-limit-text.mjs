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

function single(field,f) {
  if (f.op === "multipleOf") return field + " is a multiple of " + f.factor;
  return field + (f.op === "<=" ? " ≤ " : " ≥ ") + bound(f);
}

function describe(field, facts) {
  if (facts.length === 1) return single(field,facts[0]);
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

const covers = (prior, next) => {
  if (next.op !== prior.op) return false;
  if (prior.op === "multipleOf") return next.factor % prior.factor === 0;
  return next.source === prior.source && next.event === prior.event &&
    (prior.op === "<=" ? next.shift <= prior.shift : next.shift >= prior.shift);
};

// An exact expression can discharge a previous inequality even though it
// has disappeared from the compact limits report. Use operation-wide
// formulas only. A handler-level equality says nothing about other sends.
function exact(field, prior, eq) {
  if (eq.op !== "==" || eq.a !== field || eq.plus || eq.divisor) return false;
  if (prior.op === "multipleOf") return eq.factor % prior.factor === 0 && !eq.shift;
  return !eq.factor && prior.event == null && eq.b === prior.source &&
    covers(prior,{ ...prior,shift:eq.shift ?? 0 });
}

// Proof loss is a review question. Only separate behavior evidence can
// establish that the two releases issue different requests.
export function requestLimitChanges(before, after) {
  if (before.requestLimits?.status !== "proved" || !["none","proved"].includes(after.requestLimits?.status) ||
      after.outgoing?.status !== "analyzed" || after.requestLimits.stats?.possibleFields === 0) return [];
  const changes = [];
  for (const row of before.requestLimits.rows) {
    const { operation,field } = row;
    const sites = after.outgoing.contexts.filter(c => c.operation === operation);
    if (!sites.length) continue;
    const lines = [...new Set(sites.flatMap(c => c.lines))].sort((a,b) => a-b);
    const current = after.requestLimits.rows.find(r => r.operation === operation && r.field === field)?.facts ?? [];
    const equations = (after.outgoing.rows ?? []).filter(r => r.operation === operation &&
      r.scope === "operation").flatMap(r => r.facts);
    for (const fact of row.facts) {
      if (current.some(g => covers(fact,g)) || equations.some(g => exact(field,fact,g))) continue;
      const replacement = current.find(g => g.op === fact.op && g.event === fact.event && g.source === fact.source);
      const suffix = replacement ? ". Inferred · " + single(field,replacement) : "";
      changes.push({ kind:"request-limit", basis:"source", subject:operation, lines, field, fact, replacement,
        text:"Could not rederive " + single(field,fact) + " from this version alone" + suffix });
    }
  }
  return changes;
}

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
  } else if (bounds.length) parts.unshift(single(field,bounds.shift()));
  else parts.unshift(field);
  for (const f of bounds) {
    if (lower && upper && (f === lower || f === upper)) continue;
    parts.push((f.op === "<=" ? "≤ " : "≥ ") + bound(f));
  }
  return parts.join(" · ");
}

function visible(result, outgoing) {
  const rows = [];
  for (const row of result?.rows ?? []) {
    const equations = (outgoing?.rows ?? []).filter(e => e.operation === row.operation &&
      e.scope === "operation").flatMap(e => e.facts);
    const remaining = row.facts.filter(f => !repeated(row,f,equations));
    if (remaining.length) rows.push({...row,facts:remaining});
  }
  return rows;
}

export function requestLimitMessages(result, outgoing) {
  return visible(result,outgoing).map(r=>r.operation+" · "+describe(r.field,r.facts));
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

// Never cut a margin off the end of a bound in the short report.
export function shortRequestLimits(proof, priority) {
  if (proof?.status!=="proved" || proof.requestLimits?.status!=="proved") return [];
  const rows = visible(proof.requestLimits,proof.outgoing).sort((a,b)=>
    Number(b.kind==="write")-Number(a.kind==="write") || b.facts.length-a.facts.length);
  const lines = [];
  for (const {operation,field,facts,lines:sites} of rows) {
    // Save the plain upper bound for the detailed report when the brief
    // already shows the calculation and its origin at every issue site.
    const [f] = facts;
    if (priority?.operation===operation && priority.field===field &&
        sites.length===priority.lines.length && sites.every(n=>priority.lines.includes(n)) &&
        facts.length===1 && f.op==="<=" && f.shift===0 && f.event===priority.source?.event &&
        f.source===priority.source?.field) continue;
    const name = operation+"."+field.replace(/^sent\./,"");
    for (const group of [facts.filter(f=>!f.event),facts.filter(f=>f.event)]) {
      if (!group.length) continue;
      const line = "Proved · "+describe(name,group)+".";
      if (line.length<=126) lines.push(line);
      else for (const f of group) {
        const short = "Proved · "+single(name,f)+".";
        if (short.length<=126) lines.push(short);
      }
    }
    if (lines.length) break;
  }
  return lines.slice(0,2);
}

export function shortLimitChange(change) {
  if (!change.replacement) return;
  const {subject,field,replacement,fact} = change, name = subject+"."+field.replace(/^sent\./,"");
  const margin = f=>f.shift<0 ? "minus "+(-f.shift) : f.shift>0 ? "plus "+f.shift : "plus 0";
  const line = fact.op==="multipleOf" ?
    "Proved multiples for "+name+" · "+fact.factor+" before, "+replacement.factor+" now." :
    "Proved · "+name+" "+(fact.op==="<=" ? "≤ " : "≥ ")+bound({...fact,shift:0})+
      " "+margin(fact)+" before, "+margin(replacement)+" now.";
  if (line.length<=126) return line;
}

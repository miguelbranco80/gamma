// Read values from the generated interpreter. No symbolic terms or
// candidate generation code is shared with the induction pass.
import { wireKey } from "./load.mjs";

export function observed(vars, field) {
  if (typeof field !== "string") return field;
  if (field.startsWith("queued(") || field.startsWith("handled(")) return vars.counts.get(field) ?? 0;
  const [role, ...path] = field.split(".");
  return path.reduce((x, k) => Object.hasOwn(x ?? {}, wireKey(k)) ? x[wireKey(k)] : undefined, vars[role]);
}

export function inspectFact(vars, fact) {
  const { a, op, b, shift = 0 } = fact;
  const left = observed(vars, a), right = observed(vars, b);
  if (left === undefined || right === undefined || typeof left !== typeof right) return { fact, left, right };
  if (fact.plus) {
    const other = observed(vars, fact.plus);
    if ([left, other, right].every(Number.isSafeInteger)) {
      const total = BigInt(left) + BigInt(other);
      if (op === ">=" && total >= BigInt(right) || op === "<=" && total <= BigInt(right)) return;
    }
    return { fact, left, other, right };
  }
  const y = shift ? right + shift : right;
  const holds = { "==": left === y, "!=": left !== y, "<=": left <= y, ">=": left >= y,
    "<": left < y, ">": left > y, "or": left || y, "orNot": !left || !y };
  if (!Object.hasOwn(holds, op) || !holds[op]) return { fact, left, right };
}

// Include the individual decisions of an immediate FIFO replay. A later
// entry can replace a pending command. Count it once at its issuing step.
export function invariantAudit(proof, stats) {
  if (proof?.status !== "proved") return;
  const states = new Map(proof.states.map(s => [s.tag, s]));
  const bounds = proof.requests.flatMap(r => {
    const n = r.upperBound ?? r.withSingleReply?.upperBound;
    return n === undefined ? [] : [{ a: "queued(" + r.operation + ")", op: "<=", b: n }];
  });
  const rules = Map.groupBy(proof.prerequisites ?? [], r => r.from);
  const sampled = stats.induction = { decisions: 0, comparisons: 0, prerequisites: 0 };
  return (step, previous) => {
    const counts = new Map(previous?.counts);
    const increment = k => counts.set(k, (counts.get(k) ?? 0) + 1);
    let before = step.previous;
    for (const { from, event, handled, entered, next, sends } of step.snapshots) {
      const prior = { start: step.frame.context, saved: before?.value, input: event?.payload, init: step.init, now: step.frame.now };
      for (const rule of rules.get(from) ?? []) {
        if (rule.event !== (event?.kind ?? null)) continue;
        if (rule.kind === "entry" ? !(entered && next.tag === rule.target) : !sends.includes(rule.target)) continue;
        const problem = { check: "induction", from, event: rule.event, target: rule.target, reason: "Execution refutes a prerequisite" };
        if (rule.excluded) return { miss: { ...problem, excluded: true } };
        for (const fact of rule.facts) {
          const miss = inspectFact(prior, fact);
          if (miss) return { miss: { ...problem, ...miss } };
          sampled.prerequisites++;
        }
      }
      before = next;
      if (handled && event.kind.includes("::")) increment("handled(" + event.kind.split("::")[0] + ")");
      for (const kind of sends) increment("queued(" + kind + ")");
      const row = states.get(next.tag);
      if (!row || row.excluded) return { miss: { check: "induction", reason: "Execution reached an excluded state", state: next.tag } };
      const vars = { start: step.frame.context, saved: next.value, counts };
      for (const fact of [...row.facts, ...bounds]) {
        const miss = inspectFact(vars, fact);
        if (miss) return { miss: { check: "induction", reason: "Execution refutes an inductive fact", state: next.tag, ...miss } };
        sampled.comparisons++;
      }
      sampled.decisions++;
    }
    return { counts };
  };
}

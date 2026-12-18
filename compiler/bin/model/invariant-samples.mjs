// Read values from the generated interpreter. No symbolic terms or
// candidate generation code is shared with the induction pass.
import { rankingAudit } from "./ranking-audit.mjs";
import { requestLimitAudit } from "./request-limit-audit.mjs";
import { replyTotalAudit } from "./reply-total-audit.mjs";
import { replyBalanceAudit } from "./reply-balance-audit.mjs";
import { wireKey } from "./load.mjs";

export function observed(vars, field) {
  if (typeof field !== "string") return field;
  if (field.startsWith("queued(") || field.startsWith("handled(")) return vars.counts.get(field) ?? 0;
  const [role, ...path] = field.split(".");
  // A local request passes its sole argument as the subject.
  if (role === "sent" && vars.local) path.shift();
  return path.reduce((x, k) => {
    if (k === "#isSome") return x?.tag === "Some" ? true : x?.tag === "None" ? false : undefined;
    if (k === "#isOk") return x?.tag === "Ok" ? true : x?.tag === "Err" ? false : undefined;
    if (k.startsWith("#is_")) return typeof x?.tag === "string" ? x.tag === k.slice(4) : undefined;
    if (k.startsWith("#as_")) return x?.tag === k.slice(4) ? x.value : undefined;
    if (k.startsWith("#")) return x?.tag === k.slice(1) ? x.value : undefined;
    return Object.hasOwn(x ?? {}, wireKey(k)) ? x[wireKey(k)] : undefined;
  }, vars[role]);
}

export function inspectFact(vars, fact) {
  const { a, op, b, shift = 0 } = fact;
  const left = observed(vars, a), right = observed(vars, b);
  if (left === undefined || right === undefined || typeof left !== typeof right) return { fact, left, right };
  if (op==="forbids") {
    const third=observed(vars,fact.c);
    if (fact.values?.length===3 && [left,right,third,...fact.values].every(v=>typeof v==="boolean") &&
        (left!==fact.values[0] || right!==fact.values[1] || third!==fact.values[2])) return;
    return {fact,left,right,third};
  }
  if (fact.plus) {
    const other = observed(vars, fact.plus);
    if ([left, other, right].every(Number.isSafeInteger)) {
      const total = BigInt(left) + BigInt(other);
      if (op === ">=" && total >= BigInt(right) || op === "<=" && total <= BigInt(right) ||
          op === "==" && total === BigInt(right)) return;
    }
    return { fact, left, other, right };
  }
  if (fact.factor || fact.divisor || shift) {
    if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) {
      const y = BigInt(right);
      const expected = fact.factor ? y * BigInt(fact.factor) :
        fact.divisor ? y / BigInt(fact.divisor) : y + BigInt(shift);
      if (op === "==" && BigInt(left) === expected) return;
    }
    return { fact, left, right };
  }
  const holds = { "==": left === right, "!=": left !== right, "<=": left <= right, ">=": left >= right,
    "<": left < right, ">": left > right, "or": left || right, "orNot": !left || !right,
    "implies": !left || right };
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
  const outgoing = Map.groupBy(proof.outgoing?.rows ?? [], r => r.operation);
  const sampled = stats.induction = { decisions: 0, comparisons: 0, prerequisites: 0, outgoing: 0 };
  const progress = rankingAudit(proof.ranking, observed, sampled);
  const limits = requestLimitAudit(proof.requestLimits, observed, sampled);
  const totals = replyTotalAudit(proof.replyTotals, observed, sampled);
  const balances = replyBalanceAudit(proof.replyBalances, observed, sampled);
  return (step, previous) => {
    const checked = limits?.(step, previous);
    if (checked?.miss) return checked;
    const counts = new Map(previous?.counts);
    const increment = k => counts.set(k, (counts.get(k) ?? 0) + 1);
    let before = step.previous;
    for (const snapshot of step.snapshots) {
      const { from, event, handled, entered, next, sends, requests } = snapshot;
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
      for (const { kind, payload, local } of requests) for (const row of outgoing.get(kind) ?? []) {
        if (row.scope !== "operation" && (row.from !== from || row.event !== (event?.kind ?? null))) continue;
        const vars = { ...prior, sent: payload, local };
        for (const fact of row.facts) {
          const miss = inspectFact(vars, fact);
          if (miss) return { miss: { check: "induction", reason: "Execution refutes an outgoing equation",
            from, event: event?.kind ?? null, target: kind, ...miss } };
          sampled.outgoing++;
        }
      }
      const mismatch = progress?.(snapshot, prior, counts) ?? totals?.(snapshot, prior, counts) ??
        balances?.(snapshot, prior, counts);
      if (mismatch) return { miss: mismatch };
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
    return { counts, ...checked };
  };
}

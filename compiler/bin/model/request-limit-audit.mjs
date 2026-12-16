// A separate integer evaluator for generated executions. A late replay
// replaces an older reading only when its event actually runs a handler.
export function requestLimitAudit(result, observed, sampled) {
  if (result?.status !== "proved") return;
  const byRoute = Map.groupBy(result.rows, r => r.operation);
  const history = Map.groupBy(result.rows.flatMap(row => row.facts).filter(f => f.event !== undefined), f => f.event);
  sampled.requestLimits = 0;
  return (step, previous) => {
    const inputs = new Map(previous?.limitInputs);
    for (const { from, event, handled, requests } of step.snapshots) {
      if (!event || handled) {
        const key = event?.kind ?? null;
        const fields = history.get(key);
        if (fields) inputs.set(key,new Map(fields.map(f => [f.source,
          observed({ init:step.init, input:event?.payload },f.source)])));
      }
      for (const { kind, payload, local } of requests) for (const row of byRoute.get(kind) ?? []) {
        const left = observed({ sent:payload, local },row.field);
        for (const fact of row.facts) {
          const { op, source, factor, shift } = fact;
          const right = op === "multipleOf" ? factor : fact.event === undefined ?
            observed({ start:step.frame.context },source) : inputs.get(fact.event)?.get(source);
          let ok = false;
          if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) {
            const a = BigInt(left), b = BigInt(right);
            if (op === "multipleOf") ok = b > 1n && a % b === 0n;
            if (op === "<=") ok = a <= b + BigInt(shift);
            if (op === ">=") ok = a >= b + BigInt(shift);
          }
          if (!ok) return { miss:{ check:"induction", reason:"Execution refutes a numeric request limit",
            from, event:event?.kind ?? null, target:kind, field:row.field, fact, left, right } };
          sampled.requestLimits++;
        }
      }
    }
    return { limitInputs:inputs };
  };
}

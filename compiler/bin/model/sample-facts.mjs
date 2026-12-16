// Evaluate the reported expression rather than the helper that built the
// command. The independent evaluator uses exact integer intermediates.
import { methodOf, requireThat, same } from "./load.mjs";
const field = (v, path) => path.reduce((r, key) => r?.[key], v);

function value(term, init) {
  const [op, a, b] = term;
  if (op === "arg") return field(init, term.slice(1));
  if (["int", "lit", "bool"].includes(op)) return a;
  if (op === "record") return Object.fromEntries(Object.entries(a).map(([k, t]) => [k, value(t, init)]));
  const x = value(a, init), y = value(b, init);
  if (op === "+" && typeof x === "string" && typeof y === "string") return x + y;
  requireThat(Number.isSafeInteger(x) && Number.isSafeInteger(y), "Invalid numeric argument in the reported expression");
  const m = BigInt(x), n = BigInt(y);
  const calculation = { "+": () => m + n, "-": () => m - n, "*": () => m * n, "/": () => m / n };
  requireThat(Object.hasOwn(calculation, op), "Unsupported request expression");
  const result = Number(calculation[op]());
  requireThat(Number.isSafeInteger(result), "Reported expression exceeds the integer range");
  return result;
}

// The comparison may merge paths at one saved snapshot. Check only the
// actual prefix that reached it. A matched prefix is never a proof.
export function auditFacts(model) {
  const { automatic: a, requestSources } = model;
  const limits = new Map(a.requests.map(r => [r.operation, r.maxSends]));
  const methods = new Map(a.recipientWrites.methods.map(m => [m.method, m]));
  const fields = new Map([...limits.keys()].map(op => [op, requestSources.fields
    .filter(f => f.name.startsWith(op + "."))
    .map(f => ({ ...f, path: f.name.slice(op.length + 1).split(".") }))]));

  const origins = new Map(requestSources.replyOrigins.map(o => [o.field, o.sources]));

  function answered(answer, obtained, replies, init) {
    const events = replies.filter(e => e.reply === answer.reply).reverse();
    return events.some((e, i) => {
      if ((answer.saturated ? i < answer.later : i !== answer.later) || e.receivedIn !== answer.receivedIn) return false;
      if (!same(obtained, field(e.payload, answer.path))) return false;
      const op = answer.reply.split("::")[0];
      const requests = requestSources.replyRequests.find(r => r.operation === op && r.receivedIn === answer.receivedIn);
      return requests?.lines.length && requests.fields.every(f => !f.term ||
        same(value(f.term, init), e.local ? e.issued : e.issued[f.name]));
    });
  }

  return function audit({ commands, received }, previous, trace, stats) {
    const init = trace[0].init;
    const prior = [...(previous?.calls ?? [])];
    const replies = [...(previous?.replies ?? [])];
    if (received) replies.push(received);
    for (const cmd of commands) {
      const { kind, payload, local } = cmd;
      const method = methodOf(kind);
      prior.push({ method, kind, payload });
      const count = prior.filter(p => p.kind === kind).length, max = limits.get(kind);
      if (max === undefined || (max !== null && count > max)) {
        return { miss: { reason: "Request count exceeds the model", kind, count, max } };
      }
      stats.commands++;
      const write = methods.get(method);
      if (write) {
        const calls = prior.filter(p => p.method === method);
        const bodies = [];
        for (const c of calls) if (!bodies.some(b => same(b, c.payload))) bodies.push(c.payload);
        if ((write.maxQueued !== null && calls.length > write.maxQueued)
            || (write.maxDistinctPayloads !== null && bodies.length > write.maxDistinctPayloads)) {
          return { miss: { reason: "Method count or distinct payload limit exceeded", method,
            count: calls.length, distinct: bodies.length } };
        }
      }
      for (const f of fields.get(kind)) {
        if (!f.stable && !f.copyFrom.length) continue;
        // Local handoffs have a single subject, without the parameter
        // record used in remote commands.
        const obtained = field(payload, local ? f.path.slice(1) : f.path);
        if (f.stable) {
          const expected = value(f.term, init);
          if (obtained === undefined || !same(expected, obtained)) {
            return { miss: { reason: "Request expression disagrees with execution", field: f.name, expected, obtained } };
          }
          stats.values++;
        }
        if (f.copyFrom.length) {
          const found = f.copyFrom.some(([source, id, ...path]) => source === "arg" ?
            same(obtained, field(init, [id, ...path])) :
            source === "input" && trace.some(t => t.event?.kind === id && same(obtained, field(t.event.payload, path))));
          if (obtained === undefined || !found) {
            return { miss: { reason: "No corresponding input in this history", field: f.name, sources: f.copyFrom, obtained } };
          }
          stats.copies++;
        }
        const answers = origins.get(f.name);
        if (answers) {
          if (!answers.some(a => answered(a, obtained, replies, init))) {
            return { miss: { reason: "No matching handled reply and issuing request", field: f.name, answers, obtained } };
          }
          stats.answers++;
        }
      }
    }
    return { requests: { calls: prior, replies } };
  };
}

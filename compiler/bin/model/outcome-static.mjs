import { requireThat } from "./load.mjs";

// Direct top-level references are a request to preserve an input, including
// at sites no example visited. See outcome-concat for computed strings.
export function forwarding(spec, origins) {
  const checks = [];
  for (const { op, request } of [spec.write, spec.lookup]) {
    for (const [field, template] of Object.entries(request)) {
      if (typeof template !== "string" || !/^\$args\.[A-Za-z_]\w*$/.test(template)) continue;
      const arg = template.slice(6);
      const sites = origins.filter(s => s.op === op)
        .map(s => ({ line: s.line, source: Object.hasOwn(s.fields, field) ? s.fields[field] : null }));
      checks.push({ op, field, arg, sites });
    }
  }
  return checks;
}

// A state is visited at most twice, before and after the first write.
// Explore all guards and allow every declared trigger. A path here may
// be infeasible. Only the recipient model can report a double commit.
export function writeBound(spec, routes) {
  const op = spec.write.op;
  const trace = repeated(routes, edge => edge.sends.filter(s => s === op).length);
  if (trace) return { op, status: spec.recipient === "append" ? "unverified" : "requires-idempotence", trace };
  return { op, status: "at-most-one" };
}

export function repeated(routes, count) {
  const next = new Map();
  for (const edge of routes) {
    if (!next.has(edge.from)) next.set(edge.from, []);
    next.get(edge.from).push(edge);
  }
  // The null source has one outgoing edge per startup decision. They are
  // alternatives, never sequential issues. All share the same empty past.
  requireThat(next.get(null)?.length > 0, "Missing initial outcome route");
  const queue = [{ state: null, sent: 0 }];
  const seen = [new Set(), new Set()];
  for (const current of queue) {
    for (const edge of next.get(current.state) ?? []) {
      const sent = current.sent + count(edge);
      if (sent >= 2) {
        const trace = [edge];
        for (let p = current; p.edge; p = p.previous) trace.push(p.edge);
        return trace.reverse();
      }
      if (seen[sent].has(edge.to)) continue;
      seen[sent].add(edge.to);
      queue.push({ state: edge.to, sent, previous: current, edge });
    }
  }
  return null;
}

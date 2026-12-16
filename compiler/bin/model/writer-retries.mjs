// A successful single-item script can reach the same pending write
// through a retry. Reuse only its proposed answers. Never reuse a state,
// claim, assignment, or receipt from another execution.
import { same } from "./load.mjs";

const pending = step => step.frame.pending[0];

// Prefer a sibling changing several fields at once. A single queue
// assignment can otherwise exhaust the replay budget with similar values.
export function prioritize(paths) {
  const [first,...rest] = paths;
  if (!first || !pending(first.at(-1))) return paths;
  const data = pending(first.at(-1)).payload;
  const score = path => {
    const other = pending(path.at(-1));
    return other ? Object.keys(data).filter(k => !same(data[k],other.payload[k])).length : 0;
  };
  return [first,...rest.sort((a,b) => score(b)-score(a))];
}

export function* retries(routes,baseline,hits) {
  const at = baseline.findIndex(s => s.resume);
  if (at < 1) return;
  for (const [group,route] of routes) {
    if (!group.row.later || hits.some(([g]) => g === group)) continue;
    const last = route.at(-1);
    const join = baseline.slice(0,at).findIndex(step =>
      step.frame.state.tag === last.frame.state.tag && pending(step)?.kind === pending(last).kind);
    if (join < 0) continue;
    yield {group, stages:[...route.slice(1),...baseline.slice(join+1)]};
  }
}

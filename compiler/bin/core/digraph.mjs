export function reverse(edges) {
  const back = edges.map(()=>[]);
  for (const [i,out] of edges.entries()) for (const {to} of out) back[to].push(i);
  return back;
}

// Kosaraju with explicit stacks so a long finite path cannot exhaust
// the JS call stack. Yield the components of the induced
// graph in topological order, from sources to sinks.
export function* components(edges,back,allowed,subset=edges.keys()) {
  const unseen = new Set();
  for (const i of subset) if (allowed(i)) unseen.add(i);
  const order = [];
  for (const root of unseen) {
    const stack = [[root,0]];
    unseen.delete(root);
    while (stack.length) {
      const frame = stack.at(-1);
      const [i,j] = frame;
      if (j === edges[i].length) {
        order.push(i);
        stack.pop();
        continue;
      }
      frame[1]++;
      const {to} = edges[i][j];
      if (unseen.delete(to)) stack.push([to,0]);
    }
  }
  const pending = new Set(order.reverse());
  for (const root of pending) {
    const component = new Set([root]);
    pending.delete(root);
    for (const i of component) for (const j of back[i]) if (pending.delete(j)) component.add(j);
    yield component;
  }
}

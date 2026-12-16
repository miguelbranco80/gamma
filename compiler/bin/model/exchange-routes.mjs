// A merged count graph is useful for choosing an experiment. It has
// forgotten data, guards and time. Rebuild every step in the executable
// decision model and the ordinary SQLite runner before accepting a hit.
function* paths(graph,g,bounds,gaps,stats,callers) {
  const queue = [{ links:graph,steps:[] }];
  const before = new Set([graph]), after = new Set();
  // For equally short routes prefer a caller input over assuming a loss.
  const order = h => callers.includes(h.event) ? 0 : h.event?.endsWith("::TimedOut") ? 2 : 1;
  let found = 0;
  for (const { links,steps,anchor } of queue) {
    if (steps.length >= bounds.steps) { gaps.add("route length"); continue; }
    const ordered = [...links].sort(([a],[b]) => order(a.h)-order(b.h));
    for (const [{h,r,sends},to] of ordered) {
      if (stats.routeMoves >= bounds.frontier) { gaps.add("route frontier"); return; }
      stats.routeMoves++;
      if (h.event?.endsWith("::UncertainCrash")) continue;
      const selected = h === g.h ? steps.length : anchor, marked = selected !== undefined;
      const next = [...steps,{from:h.from,event:h.event,to:r.to,fields:{now:0}}];
      if (marked && sends.some(s => s.kind === "write" && s.operation === g.row.operation)) {
        if (found++ >= bounds.prefixes) { gaps.add("route prefixes"); return; }
        stats.routes++;
        yield {anchor:selected,steps:next};
      }
      const visited = marked ? after : before;
      if (visited.has(to)) continue;
      visited.add(to);
      queue.push({links:to,steps:next,anchor:selected});
    }
  }
}

// Reuse only starting data and caller payloads. All reply metadata and
// timer deadlines must be recovered from the live queue on each side.
function seed(path,callers,events,init) {
  const pending = events.filter(s => callers.includes(s.event.kind));
  const steps = path.steps.map((step,i) => {
    if (!i) return {...step,seed:{init}};
    const at = pending.findIndex(s => s.event.kind === step.event);
    if (at < 0) return step;
    const {event:{kind,payload}} = pending.splice(at,1)[0];
    const event = payload === undefined ? {kind} : {kind,payload};
    return {...step,seed:{event}};
  });
  return {...path,steps};
}

// A source-guided same-decision hit can also unlock a longer route.
// Copy only its fresh start and caller data, never the response sequence,
// outstanding work, conclusion or state of the earlier execution.
export function* routeSamples(groups) {
  for (const {row} of groups) {
    if (row.scope !== "same-decision" || row.source !== "caller") continue;
    const pair = row.pairs?.[0];
    const a = row.example ?? pair?.before, b = pair?.after ?? a;
    if (a) yield { operation:row.operation, events:a.inputs.slice(1),
      before:{init:a.inputs[0].init}, after:{init:b.inputs[0].init} };
  }
}

function* questions(plan,routes,g,bounds,gaps,samples) {
  for (const path of routes) {
    let paired = 0;
    for (const pair of samples) {
      if (pair.operation !== g.row.operation) continue;
      if (paired++ >= bounds.pairs) { gaps.add("route pairs"); break; }
      yield {from:"pendingGraph",sides:[pair.before,pair.after].map(s =>
        seed(path,plan.callers,pair.events,s.init))};
    }
    if (g.row.example) return;
    yield {from:"pendingGraph",sides:[path]};
  }
}

// Give short routes a chance before a single unsatisfied caller guard
// exhausts the remaining decision budget.
export function routeSearch(plan,graph,unresolved,bounds,gaps,stats,samples) {
  const trials = [];
  for (const g of unresolved) {
    if (g.row.reachability === "excluded") continue;
    const routes = [...paths(graph,g,bounds,gaps,stats,plan.callers)];
    if (routes.length) trials.push({g,length:routes[0].steps.length,
      questions:questions(plan,routes,g,bounds,gaps,samples)});
  }
  return trials.sort((a,b) => a.length-b.length);
}

import { dependencies } from "./numeric-thresholds.mjs";

const saved = k => k === "saved" || k.startsWith("saved.");

// A guard or answer can depend on several earlier writes to the same
// state. Try one stay per writer of a still-uncovered field before the
// ordinary search spends its budget repeating just one or two events.
// A syntactically changed term only suggests an input. The path still
// needs all its guards and a successful concrete replay.
export function writers({ smt, handlers, timers }, targets) {
  // Only callers can supply these freely. Replies need live requests
  // and alarms depend on the actual schedule.
  const callers = handlers.filter(h => h.event && !h.event.includes("::") &&
    !timers.some(t => t.state === h.from && t.event === h.event));
  const stays = Map.groupBy(callers.flatMap(h => h.routes
    .filter(r => !r.entered && r.to === h.from)
    .map(r => ({ h, r }))), s => s.h.from);
  let used;
  for (const target of targets) {
    const options = stays.get(target.h.from);
    if (!options || options.length < 2) continue;
    used ??= dependencies(smt);
    // Include both copies of saved state in the dependency walk.
    const vars = target.h.vars;
    const needed = new Set(used({ vars, shape: vars }, [target.goal]).map(([k]) => k).filter(saved));
    const via = [];
    for (const step of options) {
      const { h, r } = step;
      const writes = [...needed].filter(k => r.updates[k] && r.updates[k] !== h.vars[k]);
      if (!writes.length) continue;
      via.push(step);
      for (const k of writes) needed.delete(k);
    }
    if (via.length > 1) target.stays = via;
  }
  return targets;
}

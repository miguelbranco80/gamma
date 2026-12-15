import { requireThat } from "./load.mjs";

// A duration belongs to the named timer. Every declaration must agree,
// including a second site behind an untested branch.
export function timerClaims(spec, timers) {
  const expected = new Map();
  for (const step of spec.before ?? []) if (step.afterMs !== undefined) expected.set(step.timer, step.afterMs);
  return Array.from(expected, ([event, afterMs]) => {
    const sites = timers.filter(site => site.event === event);
    requireThat(sites.length > 0, "No declaration for timer " + event);
    for (const site of sites) {
      requireThat(site.afterMs === afterMs, event + " in " + site.state + " at line " + site.line +
        " declares " + site.afterMs + " ms. Expected " + afterMs + " ms at every declaration.");
    }
    return { event, afterMs, sites };
  });
}

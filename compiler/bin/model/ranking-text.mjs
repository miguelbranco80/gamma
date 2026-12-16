// Keep inactivity distinct from success. A transaction can process
// multiple handlers, and a live instance can stop committing forever.
export function printRanking(r, log = console.log) {
  if (!r) return;
  if (r.status === "unverified") { log("  Source repetition check unavailable.", r.error); return; }
  for (const m of r.measures) {
    const hit = m.strict.find(x => r.steps.some(e => e.id === x.id && e.finite === "rank"));
    if (!hit) continue;
    const e = r.steps.find(s => s.id === hit.id);
    const verb = m.direction === "increasing" ? "rises from at most" : "falls from at least";
    log("  On a path from " + e.from + " to " + e.to + " at L" + e.line +
      ", " + m.field + " " + verb + " " + hit.bound + ".");
    log("    That path can run only finitely often, even with arbitrary replies.");
    break;
  }
  if (!r.sufficient) {
    const left = r.steps.filter(e => !e.finite);
    const e = left.find(s => !/::(TimedOut|UncertainCrash)$/.test(s.event)) ?? left[0];
    log("  The source proof leaves endless repetition open in " + e.from + " on " + e.event + ".");
    return;
  }
  const needs = kind => r.assumptions.filter(c => c.kind === kind);
  const calls = needs("caller"), services = needs("service"), conditions = [];
  if (needs("reply").length) conditions.push("Each handled reply consumes a separate queued request.");
  if (needs("timer").length) conditions.push("Each handled alarm consumes a separate timer.");
  if (calls.length) conditions.push("Eventually the machine stops handling " + (calls.length <= 3 ?
    calls.map(a => a.event).join(", ") : "caller inputs") + ".");
  if (services.length) {
    const routes = services.length > 3 ? "each remote call" : services.map(a => a.operation).join(", ");
    conditions.push("On " + routes + ", infinitely many handled losses imply infinitely many handled answers per route.");
  }
  if (conditions.length) {
    log("  From a fresh start, only finitely many handler steps can commit under these assumptions");
    for (const line of conditions) log("    " + line);
  } else log("  From a fresh start, only finitely many handler steps can commit.");
  log("  This result still permits an endless wait.");
}

// Compare the assumptions used by the proofs. A different successful
// proof might still be possible with the old ones.
export function rankingChanges(prior,current) {
  if (!prior?.sufficient || !["proved","conditional"].includes(prior.status)) return [];
  const item = { kind:"ranking", basis:"source", subject:"Handler repetition", before:prior.sufficient };
  if (!current?.sufficient || !["proved","conditional"].includes(current.status)) {
    return [{ ...item, after:current?.status, text:"No longer proved that successful handlers stop repeating" }];
  }
  const id = c => JSON.stringify([c.kind,c.operation,c.event,c.losses?.toSorted(),c.answers?.toSorted()]);
  const previous = new Set(prior.assumptions.map(id));
  return current.assumptions.filter(c => !previous.has(id(c))).map(c => {
    const name = c.operation ?? c.event;
    const change = {
      caller: "only finitely many handled " + name + " inputs",
      reply: "one separate queued request per handled " + name + " reply",
      timer: "one separate arming per handled " + name + " alarm",
      service: "recurring handled answers if " + name + " keeps reporting losses",
    }[c.kind];
    return { ...item, after:current.sufficient, condition:c, text:"The new proof also assumes " + change };
  });
}

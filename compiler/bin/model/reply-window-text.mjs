// The source fact concerns the immediate commit. The state after both
// deliveries is only an example and can depend on the reply payload.
const time = ms => ms % 1000 === 0 ? ms/1000 + "s" : ms + "ms";

function result(outcome) {
  const views = Object.values(outcome.views);
  const s = views.length === 1 && typeof views[0] === "string" ? views[0] : null;
  return s && s.length <= 36 ? JSON.stringify(s) : outcome.to;
}

function rule(r) {
  const { before,at,after } = r.zones;
  const due = r.offset ? r.date + (r.offset > 0 ? " + " : " − ") + time(Math.abs(r.offset)) :
    r.timer + "’s due time";
  if (r.kind === "option" && before === "filled" && after === "empty") {
    const when = at === "filled" ? "before or at " : "before ";
    return r.event + " can fill an empty " + r.field + " slot only " + when + due + ".";
  }
  const target = r.kind === "tag" ? "next state" : r.field + " initially " + r.labels[0];
  return r.event + " · " + target + " relative to " + due + " · before " + before + ", at " + at + ", after " + after + ".";
}

function race(r,order) {
  const hit = r.sample?.points.find(p => p.alarmFirst && result(p.replyFirst) !== result(p.alarmFirst));
  if (hit && order?.atMs === hit.atMs && order.state === r.state &&
      [r.event,r.timer].every(name => order.before.some(t => t.event.kind === name))) return;
  if (hit) return "At " + time(hit.atMs) + " · " + r.event + " first → " + result(hit.replyFirst) +
    ", " + r.timer + " first → " + result(hit.alarmFirst) + ".";
}

function witnessed(report) {
  if (report?.status !== "analyzed") return [];
  return report.rows.filter(r => r.status === "witnessed" && r.sample)
    .sort((a,b) => Number(!!race(b)) - Number(!!race(a)));
}

export function shortReplyWindows(report,order) {
  return witnessed(report).slice(0,2).flatMap(r => [rule(r),race(r,order)].filter(Boolean)).slice(0,3);
}

export function printReplyWindows(report,log = console.log) {
  if (report?.status !== "analyzed") return;
  const rows = witnessed(report);
  if (rows.length) log("  If the reply commits with the alarm active · source checks and simulated SQLite runs");
  for (const r of rows.slice(0,4)) {
    const { points,event } = r.sample;
    log("    L" + r.line + " · " + rule(r));
    const examples = points.map(p => time(p.atMs) + " → " + p.replyFirst.to);
    log("      #" + event.attemptId + " reply first · " + examples.join(", "));
    if (race(r)) log("      " + race(r));
  }
  const open = report.rows.length - rows.length;
  if (open) log("    No complete live reply example for " + open + " conditional clock " + (open === 1 ? "check." : "checks."));
}

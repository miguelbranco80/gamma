// Keep equality of dates distinct from evidence of an adapter handoff.
const time = ms => ms%1000 === 0 ? ms/1000+"s" : ms+"ms";
const firstPoint = s => s.points.find(p => p.atMs === s.dates[s.first]);
const late = row => row.samples.find(s => firstPoint(s)?.status === "adapter");

function rows(report) {
  if (report?.status !== "analyzed") return [];
  return report.rows.filter(r => r.samples.length && (r.proved.length || late(r)))
    .sort((a,b) => Number(!!late(b)) - Number(!!late(a)));
}

function equation(row) {
  const subject = row.operation + (row.event ? " on " + row.event + " in " + row.state : " on init");
  const key = row.proved[0];
  if (!key) return subject + " · cutoff relation open.";
  const fields = row.fields.join(", ");
  const rhs = key === "minimum" ? "min(" + fields + ")" : key === "maximum" ? "max(" + fields + ")" : key;
  return subject + " · cutoff = " + rhs + ".";
}

function trial(s,compact=false) {
  const point = firstPoint(s);
  const result = point.status === "adapter" ? "test adapter called" : "Expired without handoff";
  const start = "Claim #" + s.command.attemptId + " at " + time(point.claimedAtMs) + " · " + result +
    " at " + s.first + " (" + time(point.atMs) + ")";
  const end = ". Cutoff " + time(s.command.safeUntilMs) + ".";
  const inside = s.points.find(p => p.status === "adapter" && p.atMs > point.atMs &&
    p.atMs < s.command.safeUntilMs && Object.values(s.dates).every(t=>t===point.atMs || p.atMs<t));
  const extra = inside ? " and " + time(inside.atMs) + " in separate runs" : "";
  return compact && (start+extra+end).length > 126 ? start+end : start+extra+end;
}

export function shortRequestDates(report) {
  const row = rows(report)[0];
  if (!row) return [];
  const example = late(row);
  return [equation(row),...(example ? [trial(example,true)] : [])].filter(s=>s.length<=126);
}

export function printRequestDates(report,log = console.log) {
  const show = rows(report);
  if (!show.length) return;
  log("  Dates carried by issued writes · source comparisons and separate SQLite runs with a paused worker");
  for (const row of show.slice(0,3)) {
    log("    " + equation(row));
    for (const s of row.samples.slice(0,4)) log("      " + trial(s));
  }
}

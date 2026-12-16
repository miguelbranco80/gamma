// An earlier reminder can be intentional. Name both dates explicitly
// and keep the time of delivery separate from the scheduled time.
const saved = name => name === "saved" ? "the saved instant" : name;
const subject = (t,f) => t.state + " · " + t.event + " and " + saved(f.name);

function examples(f) {
  return ["earlier","later"].flatMap(order => {
    const e = f[order];
    if (!e) return [];
    const delta = Math.abs(e.dueAtMs - e.instantMs);
    return [delta + " ms " + order + (e.phase === "replay" ? " after deferred replay" : "")];
  }).join(" or ");
}

export function alignmentChanges(old, next) {
  if (old?.status !== "analyzed" || next?.status === "disagreement") return [];
  const changes = [];
  for (const timer of old.timers) {
    const t = next?.timers?.find(t => t.state === timer.state && t.event === timer.event);
    for (const f of timer.fields) {
      if (f.status !== "equal") continue;
      const after = t?.fields.find(g => g.name === f.name);
      if (next?.status === "analyzed" && after?.status === "equal") continue;
      const seen = next?.status === "analyzed" && after?.status === "different";
      changes.push({ kind:"timer-alignment", basis:seen ? "SQLite" : "source",
        subject:subject(timer,f), field:f.name, from:"equal", to:seen ? "different" : "open",
        text:seen ? "Previously equal. SQLite found the timer due " + examples(after) + " than the saved value."
          : "Could no longer establish that the active timer is due at the saved instant." });
    }
  }
  return changes;
}

export function printTimers(report) {
  if (report?.status === "unverified") {
    console.log("  Timer comparison unavailable.", report.error ?? "");
    return;
  }
  if (!report || report.status === "disagreement") return;
  const pairs = report.timers.flatMap(t => t.fields.map(f => ({t,f})));
  if (!pairs.length) return;
  console.log("  Active timers on fresh runs · delivery may be late");
  for (const {t,f} of pairs.slice(0,4)) {
    const description = f.status === "equal" ? "proved equal on successful steps" :
      f.status === "different" ? "SQLite found the timer due " + examples(f) :
      "equality open" + (f.match ? " despite a matching example" : "");
    console.log("   ",subject(t,f),"·",description);
  }
  if (pairs.length > 4) console.log("   ",pairs.length - 4,"more in --json");
}

const parts = ["before","at","after"];
const name = h => h.event + " in " + h.state;
const lines = h => h.samples.flatMap(s => s.times.filter(t => t.order?.change));

export function boundaryChanges(old,next) {
  if (old?.status !== "analyzed" || next?.status !== "analyzed") return [];
  const changes = [];
  for (const h of old.handlers) {
    const current = next.handlers.find(n => h.state === n.state && h.event === n.event &&
      h.timer === n.timer && h.field === n.field);
    if (!current) continue;
    for (const zone of parts) {
      const a = h.zones[zone], b = current.zones[zone];
      if (a.status !== "forced" || b.possible.length === 1 && b.possible[0] === a.possible[0]) continue;
      changes.push({ kind:"timer-boundary", basis:"source", subject:name(h), zone, field:h.field,
        from:a.possible, to:b.possible, text:"No longer proved to choose " + a.possible[0] + " " +
          zone + " " + saved(h.field) + " when it commits." });
    }
  }
  return changes;
}

// The state immediately chosen by a handler is distinct from a view
// after replay. Only a pair of actual orders can show that difference.
export function printBoundaries(report,value) {
  if (!report || report.status === "disagreement") return;
  if (report.status !== "analyzed") {
    console.log("  Timer boundary check unavailable.",report.error ?? "");
    return;
  }
  const interesting = report.handlers.filter(h => h.tags.length > 1 || lines(h).length);
  if (!interesting.length) return;
  console.log("  If the caller step commits, before any queued events replay");
  const rows = interesting.toSorted((a,b) => b.tags.length - a.tags.length);
  for (const h of rows.slice(0,3)) {
    const choices = parts.map(key => {
      const z = h.zones[key];
      const tag = z.status === "forced" ? z.possible[0] :
        z.status === "conditional" ? z.possible[0] + " (unseen)" : "open";
      return key + " → " + tag;
    });
    console.log("   ",name(h),"relative to",saved(h.field),"·",choices.join(", "));
    const times = lines(h);
    const p = times.find(t => t.due === "after") ?? times[0];
    if (p) {
      const d = p.order.change;
      console.log("    SQLite at " + p.atMs + " ms · " + d.path + " · " + h.timer + " first " +
        value(d.before) + ", " + h.event + " first " + value(d.after));
    }
  }
  if (rows.length > 3) console.log("   ",rows.length-3,"more in --json");
}

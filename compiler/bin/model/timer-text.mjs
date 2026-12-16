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

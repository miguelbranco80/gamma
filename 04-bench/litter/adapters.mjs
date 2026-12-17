// The phone service owns its own SQLite connection. A lost reply can follow a save.
export function adapters(run, inbox, calls) {
  const save = inbox.prepare("INSERT INTO messages VALUES (?, ?, ?, ?)")
  let lost = false
  return {
    Desk: {
      async count(input) {
        calls.push(["count", input])
        return typeof run.count === "number"
          ? { tag: "SignedUp", value: run.count }
          : { tag: run.count }
      }
    },
    Phone: {
      async text(input) {
        calls.push(["text", input])
        const { to, site, date, teams } = input
        if (run.reply === "Refused") return { tag: "Refused" }
        if (run.reply === "TimedOut") return { tag: "TimedOut" }
        save.run(to, site, date, teams)
        if (run.reply === "Lost" && !lost) {
          lost = true
          throw new Error("reply lost")
        }
        return { tag: run.reply === "Late" ? "TimedOut" : "Accepted" }
      }
    }
  }
}

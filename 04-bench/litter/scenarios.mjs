// Each row is a caller action or provider turn, then the board required afterwards.
// These examples can be read or run without importing the application.
const ready = ["desk", "Choose route"]
const path = ["path", "Texting", 5]
const field = ["field", "Texting", 3]
const cancelled = ["cancel", "Cancelled"]
const example = (name, count, steps, reply = "Accepted") => ({ name, count, steps, reply })

export const runs = [
  example("empty", 0, [["desk", "No volunteers"]]),
  example("missing", "Missing", [["desk", "Call desk"]]),
  example("no count", "TimedOut", [["desk", "Call desk"]]),
  example("cancel while counting", 9, [cancelled]),
  example("cancel while choosing", 9, [ready, cancelled]),
  example("early path", 9, [["path", "Counting"], ready, field, ["phone", "Text sent", 3]]),
  example("two choices", 9, [ready, path, ["field", "Texting", 5], ["phone", "Text sent", 5]]),
  example("late cancel", 9, [ready, field, ["cancel", "Texting", 3], ["phone", "Text sent", 3]]),
  example("refused", 9, [ready, path, ["phone", "Call captain", 5]], "Refused"),
  example("timeout before save", 9, [ready, field, ["phone", "Check phone", 3]], "TimedOut"),
  example("timeout after save", 9, [ready, path, ["phone", "Check phone", 5]], "Late"),
  example("reopen", 9, [ready, ["restart", "Choose route"], field, ["restart", "Texting", 3],
    ["phone", "Text sent", 3], ["restart", "Text sent", 3]]),
  example("lost after save", 9, [ready, path, ["lose", "Texting", 5], ["restart", "Texting", 5],
    ["recover", "Check phone", 5], ["restart", "Check phone", 5]], "Lost")
]

for (const count of [-1, 1.5, 121]) {
  runs.push(example("invalid " + count, count, [["reject", "Counting"]]))
}
for (const route of ["path", "field"]) {
  for (let count = 1; count <= 120; count++) {
    const teams = Math.ceil(count / (route === "path" ? 2 : 4))
    runs.push(example(route + " " + count, count, [ready, [route, "Texting", teams], ["phone", "Text sent", teams]]))
  }
}

export function* expectations(run, { site, date, captain }) {
  const calls = []
  const texts = []
  const [, final, total = 0] = run.steps.at(-1)
  for (const [action, message, teams = 0] of [["start", "Counting"], ...run.steps, ["settle", final, total]]) {
    if (action === "desk" || action === "reject") calls.push(["count", { site, date }])
    if (action === "phone" || action === "lose") {
      const text = { to: captain, site, date, teams }
      calls.push(["text", text])
      if (["Accepted", "Lost", "Late"].includes(run.reply)) texts.push(text)
    }
    const error = action === "reject" ? "RefinementError" : action === "lose" ? "reply lost" : null
    yield { action, expected: { board: { message, teams }, calls: [...calls], texts: [...texts], error } }
  }
}

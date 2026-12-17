// Each replacement appears exactly once in the corresponding original file.
export const seed = "litter-pick-500"
export const edits = [
  ["Round pairs down", "(people + 1) / 2", "people / 2"],
  ["Change field rounding", "(people + 3) / 4", "(people + 2) / 4"],
  ["Require two volunteers", "if people == 0", "if people <= 1"],
  ["Remember an early choice", "state Counting {\n    ignore Choose", "state Counting {\n    defer Choose"],
  ["Permit late cancellation", "ignore Cancel", "on Cancel => { enter Cancelled }"],
  ["Reverse desk fields", "Desk.count(site, date,", "Desk.count(date, site,"],
  ["Reverse phone fields", "Phone.text(captain, site,", "Phone.text(site, captain,"],
  ["Treat refusal as sent", "Refused => { enter Call(teams) }", "Refused => { enter Sent(teams) }"],
  ["Clear count on uncertainty", '"Check phone", teams: n', '"Check phone", teams: 0'],
  ["Resend after restart", "UncertainCrash => { enter Unsure(teams) }",
    "UncertainCrash => { send Phone.text(captain, site, date, teams, timeout: 5s) enter Texting(teams) }"],
  ["Add one team at recipient", "save.run(to, site, date, teams)", "save.run(to, site, date, teams + 1)", "adapters.mjs"],
  ["Count pairs by subtraction", "(people + 1) / 2", "people - people / 2"],
  ["Test the field first", "if narrow { (people + 1) / 2 } else { (people + 3) / 4 }",
    "if !narrow { (people + 3) / 4 } else { (people + 1) / 2 }"],
  ["Use a lower threshold", "if people == 0", "if people < 1"],
  ["Express an exclusive limit", "self >= 0 && self <= 120", "0 <= self && self < 121"],
  ["Separate desk failures", "on Desk.count::{Missing | TimedOut} => { enter MissingList }",
    "on Desk.count::Missing => { enter MissingList }\n    on Desk.count::TimedOut => { enter MissingList }"],
  ["Name the choice", "let teams = teamCount(people, route.narrow)",
    "let narrow = route.narrow\n      let teams = teamCount(people, narrow)"],
  ["Keep pending text explicitly", "state Texting(teams) {\n    ignore Choose",
    "state Texting(teams) {\n    on Choose(other) => { stay Texting(teams) }"]
]

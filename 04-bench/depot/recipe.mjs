import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const same = (id, from, to, reason) => ({ id, from, to, reason, equivalent: true });
const changed = (id, from, to, history, observation, reason) =>
  ({ id, from, to, equivalent: false, history, observation, reason });

export const key = [
  same("0f44ef1173d9",
    "actual > expected + 3 || expected > actual + 3",
    "actual >= expected + 4 || expected >= actual + 4",
    "Both quantities are integers in [0, 1000000]. Both additions fit."),
  same("fdae9d54606d",
    "if c.revision != d.stock.revision",
    "if !(c.revision == d.stock.revision)",
    "Negating equality of two revision numbers gives inequality."),
  same("753f325aea49",
    "stay Recount(d with { second: Some(next) })",
    "stay Recount(Dispute { stock: d.stock, first: d.first, second: Some(next) })",
    "The explicit constructor keeps exactly the two unchanged fields."),
  same("8a04ad97fe37",
    "None => if next.units == d.first.units { Agrees(d.first) } else { Split }",
    "None => if next.units != d.first.units { Split } else { Agrees(d.first) }",
    "Reversing the test and the arms makes the same choice."),
  same("9539f84508f7",
    "on Register.file::{TimedOut | UncertainCrash} => { enter Trace }",
    "on Register.file::TimedOut => { enter Trace }\n    on Register.file::UncertainCrash => { enter Trace }",
    "Separate handlers cover the same two replies with the same destination."),
  same("1bac511bf5d6",
    "send Register.file(bin, d.stock.revision, d.stock.expected, next.units,",
    "let stock = d.stock\n                send Register.file(bin, stock.revision, stock.expected, next.units,",
    "The local name reads the same saved record."),

  changed("5a81a563cde9",
    "m.revision > d.stock.revision", "m.revision >= d.stock.revision",
    "repeated feed", "input 2", "Receiving the same revision erases a vote."),
  changed("3269c67c0149",
    "m.revision > stock.revision", "m.revision > opening.revision",
    "out of order", "input 3", "An update older than the latest one can roll the sheet back."),
  changed("9f17c6ffa11f",
    "c.revision != d.stock.revision", "c.revision < d.stock.revision",
    "ahead of feed", "input 2", "A future count confirms an earlier revision."),
  changed("44d56e9d588a",
    "next.badge == d.first.badge", "next.badge == d.first.badge && next.units != d.first.units",
    "shortage limit", "input 2", "An unchanged count can confirm itself."),
  changed("b557a85cdcab",
    "next.badge == other.badge", "next.badge == d.first.badge",
    "repeat after split", "input 3", "The second badge gets another vote."),
  changed("dca4fc79638d",
    "None => if next.units == d.first.units", "None => if next.units == d.first.units || next.units == d.stock.expected",
    "book wins on third", "input 2", "The second count alone can reconcile a disputed bin."),
  changed("c185598fd797",
    "Agrees(other)", "Agrees(d.first)",
    "third backs second", "requests", "The register receives the dissenting badge as witness."),
  changed("008d21feb264",
    "NoMajority => { enter Manual }", "NoMajority => { stay Recount(d) }",
    "all different", "input 3", "The handheld asks for another count after three different answers."),
  changed("5774fa1aafcc",
    "actual > expected + 3", "actual >= expected + 3",
    "surplus limit", "input 2", "A surplus of exactly three goes to the lead."),
  changed("73c40e01024e",
    "actual > expected + 3 || expected > actual + 3", "actual > expected + 3",
    "major shortage", "input 2", "The threshold only applies to surpluses."),
  changed("6800d09c2fe5",
    "send Register.file(bin, d.stock.revision,", "send Register.file(bin, opening.revision,",
    "restart after split", "requests", "The report carries the starting revision after a stock change."),
  changed("175b372a830b",
    "ignore Moved", "on Moved(m) => { enter Open(Stock { revision: m.revision, expected: m.expected }) }",
    "empty bin", "input 5", "A movement interrupts a queued report."),
  changed("3046a6606953",
    "on Register.file::Stale => { enter Manual }", "on Register.file::Stale => { enter Trace }",
    "stale report", "display", "A known rejection is shown as uncertain."),
  changed("8db8c6fd0d40",
    'Display { instruction: "Filed", ticket: ticket }', 'Display { instruction: "Filed", ticket: "" }',
    "surplus limit", "display", "The handheld hides a confirmed ticket."),
];

export const hosts = [
  { id: "double-insert", history: "surplus limit", observation: "entries",
    reason: "One request inserts two variances in the register." },
  { id: "wrong-ticket", history: "surplus limit", observation: "display",
    reason: "The adapter sends back a different ticket after a successful insert." },
];

export function apply(source, variant) {
  const edit = typeof variant === "string" ? key.find(row => row.id === variant) : variant;
  assert.ok(edit);
  assert.equal(source.split(edit.from).length, 2, edit.id + " needs exactly one match");
  return source.replace(edit.from, edit.to);
}

if (import.meta.main) {
  const packet = join(import.meta.dirname, "packet");
  const original = readFileSync(join(packet, "baseline.gamma"), "utf8");
  for (const edit of [...key].sort((a, b) => a.id.localeCompare(b.id))) {
    writeFileSync(join(packet, edit.id + ".gamma"), apply(original, edit));
  }
}

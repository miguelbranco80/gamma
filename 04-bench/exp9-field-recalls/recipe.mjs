import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const read = name => readFileSync(join(here, name), "utf8");
const original = read("main.gamma");
const crew = read("crew.mjs");

function replace(text, from, to) {
  assert.equal(text.split(from).length, 2, "Expected exactly one match for " + from);
  return text.replace(from, () => to);
}

function edit(from, to, source = original) {
  return replace(source, from, to);
}

const newer = "n.number > log.latest";
const checking = original.slice(original.indexOf("  state Checking"), original.indexOf("\n}\n\nview"));
const order = "Order { notice: n.number, yard: log.yard }";
const dispatch = "send Crew.dispatch(serial, order, timeout: 5s)";
const home = "send Crew.dispatch(serial, order with { yard: firstYard }, timeout: 5s)";
const find = "send Crew.find(serial, order.notice, timeout: 5s)";
const other = "send Crew.find(order.yard, order.notice, timeout: 5s)";
const uncertain = `on Crew.dispatch::{TimedOut | UncertainCrash} => {
      ${find}
      enter Checking(order)
    }`;
const single = tag => uncertain.replace("{TimedOut | UncertainCrash}", tag);

export const sources = {
  original,
  "2354": edit(uncertain, uncertain.replace(find, other)),
  "48bf": edit("defer Notice\n    on Crew.dispatch", "ignore Notice\n    on Crew.dispatch"),
  "51a7": edit(order, "currentOrder(n.number, log)", edit("event {",
    `fn currentOrder(number: Nat, log: Log) -> Order {
  Order { notice: number, yard: log.yard }
}

event {`)),
  "612a": edit("yard: m.yard", "yard: firstYard"),
  "65c1": edit(checking, checking.replace("defer Notice", "ignore Notice")),
  "6ce2": edit(newer, "log.latest < n.number"),
  "741a": edit(uncertain, single("TimedOut") + "\n    " + single("UncertainCrash")),
  "78f4": edit(checking, checking.replace(dispatch, home)),
  "7b01": edit("        " + dispatch, "        " + home),
  "7f9c": edit(newer, "log.latest == 0 && n.number > 0"),
  "8db1": edit(checking, checking.replace("defer Move",
    "on Move(m) => { stay Checking(order with { yard: m.yard }) }")),
  "9bdd": edit(newer, "n.number != log.latest"),
  "a43e": edit(newer, "n.number >= log.latest"),
  "b4c6": edit("Issued(ticket) => { enter Ready(recorded(order, ticket))",
               "Issued(ticket) => { enter Ready(recorded(order, serial))"),
  "ba4a": edit("Found(ticket) => { enter Ready(recorded(order, ticket))",
               "Found(ticket) => { enter Ready(recorded(order, serial))"),
  "cc22": edit(checking, checking.replace(find, other)),
  "d08a": edit("latest: order.notice", "latest: 0"),
  "d4e6": edit(checking, checking.replaceAll(/\border\b/g, "request")),
  "de46": edit("Ready(log) => log.ticket",
               'Ready(log) => if log.latest == 0 { "No orders" } else { "Order on file" }'),
  "ee61": edit("log with { yard: m.yard }",
               "Log { latest: log.latest, yard: m.yard, ticket: log.ticket }"),
  "f9ad": edit("state Sending(order) {\n    defer Move", "state Sending(order) {\n    ignore Move"),
  "fd34": edit(checking, checking.replace(find, dispatch).replace("enter Checking", "enter Sending")),
};

export const hosts = {
  "12ea": replace(crew, "order.notice, order.yard", 'order.notice, order.yard.split("/")[0]'),
  "6174": replace(crew, "const row = exact.get(serial, notice)",
    'const row = db.prepare("SELECT id FROM orders WHERE notice = ? ORDER BY id LIMIT 1").get(notice)'),
};

const packet = Object.fromEntries(Object.entries(sources).map(([id, text]) => [id + ".gamma", text]));
const inputs = ["main.gamma", "OWNER.md", "crew.mjs", "histories.mjs", "exercise.mjs",
  "recipe.mjs", "run.mjs", "answers.tsv"];
const all = {
  ...Object.fromEntries(inputs.map(name => [name, read(name)])),
  ...packet,
  ...Object.fromEntries(Object.entries(hosts).map(([id, text]) => [id + ".mjs", text])),
};
const sha = text => createHash("sha256").update(text).digest("hex");
const sums = files => Object.keys(files).sort().map(name => sha(files[name]) + "  " + name + "\n").join("");
assert.equal(new Set(Object.values(sources)).size, Object.keys(sources).length);
assert.equal(new Set([crew, ...Object.values(hosts)]).size, Object.keys(hosts).length + 1);

export function verify() {
  assert.equal(sums(all), read("SHA256SUMS"), "Frozen input or generated file changed");
}

if (import.meta.main) {
  const [, , command, destination] = process.argv;
  if (command === "freeze") {
    writeFileSync(join(here, "SHA256SUMS"), sums(all), { flag: "wx" });
  } else if (command === "export" && destination) {
    verify();
    mkdirSync(destination);
    for (const [name, text] of Object.entries(packet)) writeFileSync(join(destination, name), text);
    writeFileSync(join(destination, "SHA256SUMS"), sums(packet));
    console.log(Object.keys(packet).length + " checked sources exported");
  } else {
    throw new Error("Use node recipe.mjs export NEW_DIRECTORY");
  }
}

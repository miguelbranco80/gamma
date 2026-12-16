import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The compiler sees only the resulting program. Oracle verdicts name the
// concrete disagreement that must be witnessed by running the generated code.
export const digest = text => createHash("sha256").update(text).digest("hex");
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const original = name => read(`./` + name + ".gamma");
function existing(name) {
  const parts = read("../exp6-first-use/" + name + "/main.gamma").split("\ncontract {");
  assert.equal(parts.length, 2);
  return parts[0].trimEnd() + "\n";
}

const bases = {
  badge: original("badge"),
  returns: original("returns"),
  checklist: original("checklist"),
  appointment: existing("appointments"),
  lending: existing("library"),
  reserve: existing("rooms"),
};

export const subjects = [];
function add(app, edit, group, expected, ...changes) {
  let source = bases[app];
  for (const [before, after] of changes) {
    assert.equal(source.split(before).length, 2, app + "/" + edit + " anchor " + before);
    source = source.replace(before, () => after);
  }
  assert.doesNotMatch(source, /\b(contract|policy|witness|enforce)\b/);
  assert(!subjects.some(x => x.source === source));
  subjects.push({ id: app + "/" + edit, app, group, expected, source, previous: bases[app] });
}

for (const app of Object.keys(bases)) add(app, "unchanged", "control", null);

const print = "send Press.print(order, text, timeout: 4s)";
const receipt = "send Press.receipt(order, timeout: 4s)";
const refresh = "ignore Refresh\n    on Dry";
const ready = "on Press.proof::Ready(text) => { enter Cooling(text) }";
const extract = ["machine Badge(", "fn key(id: String) -> String { id }\n\nmachine Badge("];
add("badge", "alias", "control", null,
  [print, "let id = order\n      send Press.print(id, text, timeout: 4s)"]);
add("badge", "helper", "control", null, extract,
  [receipt, "send Press.receipt(key(order), timeout: 4s)"]);
add("badge", "keep-alarm", "control", null,
  [refresh, "on Refresh => { stay Cooling(text) }\n    on Dry"]);
add("badge", "unreachable-stall", "control", null,
  [ready, "on Press.proof::Ready(text) => { if person == person { enter Cooling(text) } else { stay Rendering } }"]);
add("badge", "drop-recovery", "static", "E0602", ["{TimedOut | UncertainCrash}", "TimedOut"]);
add("badge", "ignored-result", "stuck", "stranded", [ready, "ignore Press.proof::Ready"]);
add("badge", "spent-timer", "stuck", "stranded",
  [print + "\n      enter Printing(text)", "stay Cooling(text)"]);
add("badge", "restart-alarm", "protocol", "late",
  [refresh, "on Refresh => { enter Cooling(text) }\n    on Dry"]);
add("badge", "early-print", "meaning", "early", ["after 7s", "after 6s"]);
add("badge", "receipt-owner", "protocol", "receipt",
  [receipt, "send Press.receipt(person, timeout: 4s)"]);
add("badge", "wrong-caption", "meaning", "caption",
  [print, "send Press.print(order, person, timeout: 4s)"]);
add("badge", "wrong-answer", "meaning", "answer",
  ['"Badge " + code', '"Badge issued"']);
add("badge", "retry-after-loss", "environment", "duplicate",
  [receipt + "\n      enter Checking", print + "\n      stay Printing(text)"]);

const first = "send Desk.return_item(x.code, timeout: 3s)";
const second = "send Desk.return_item(s.b.code, timeout: 3s)";
const retry = "send Desk.return_item(s.a.code, timeout: 3s)";
add("returns", "alias", "control", null,
  [retry, "let saved = s.a.code\n      send Desk.return_item(saved, timeout: 3s)"]);
add("returns", "forget-handle", "static", "E0204", ["close s.a\n      ", ""]);
add("returns", "swap-on-retry", "protocol", "loan", [retry, second]);
add("returns", "send-other", "protocol", "loan", [first, "send Desk.return_item(y.code, timeout: 3s)"]);
add("returns", "close-other", "protocol", "loan",
  ["close s.a", "close s.b"], [second, retry], ["current: s.b", "current: s.a"]);
add("returns", "forget-retry", "stuck", "stranded", [retry + "\n      ", ""]);
add("returns", "parallel", "protocol", "loan",
  [first, first + "\n    send Desk.return_item(y.code, timeout: 3s)"]);

add("checklist", "reverse-order", "control", null,
  ["exists(pass, timeout", "exists(permit, timeout"], ["    send Catalog.exists(permit, timeout: 3s)\n    enter", "    send Catalog.exists(pass, timeout: 3s)\n    enter"]);
add("checklist", "accept-one", "meaning", "premature", ["stay Checking(true)", "enter Cleared"]);
add("checklist", "cancel-other", "stuck", "stranded", ["stay Checking(true)", "enter Checking(true)"]);

add("appointment", "alias", "control", null,
  ["if now >= deadline", "let late = now >= deadline\n      if late"]);
add("appointment", "new-window", "change", null, ["now + 3s", "now + 4s"], ["after 3s", "after 4s"]);
add("appointment", "strict-cutoff", "meaning", "boundary", ["now >= deadline", "now > deadline"]);
add("appointment", "early-wake", "protocol", "timer", ["after 3s", "after 2s"]);

add("lending", "symmetric-equality", "control", null,
  ["e.patron == loan.patron", "loan.patron == e.patron"]);
add("lending", "patron-test", "meaning", "patron",
  ["e.patron == loan.patron", "e.patron != loan.patron"]);
add("lending", "wording", "change", null,
  ["Wait for this book to be returned.", "Try again after check-in."]);

add("reserve", "alias", "control", null, ["owner == operation", "operation == owner"]);
add("reserve", "wrong-slot", "protocol", "booking",
  ["Calendar.lookup(checked, slot,", "Calendar.lookup(checked, checked,"]);
add("reserve", "wrong-booker", "meaning", "customer",
  ["claim(operation, checked, slot, customer,", "claim(operation, checked, slot, operation,"]);
add("reserve", "claim-conflict", "meaning", "conflict", ["owner == operation", "owner != operation"]);

export const corpusHash = digest(JSON.stringify(subjects));

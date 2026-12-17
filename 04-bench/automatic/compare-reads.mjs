// Supplemental comparison of public observations from ordinary generated
// clients and persisted SQLite against the first decision of each comparison. No TLC.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { compare } from "../../compiler/bin/model/compare.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "@gamma/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "gamma-read-comparison-"));
process.on("exit",()=>rmSync(dir,{recursive:true,force:true}));
const exe = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const zero = "n / (n - n)", negative = "0 - n";
const cases = {
  ok: {},
  renamed: { tag: "Checking" },
  negative: { first: negative },
  renamedFailure: { tag: "Checking", first: negative },
  divisor: { first: zero },
  overflow: { first: "n * 9007199254740991" },
  other: { second: zero },
  both: { first: negative, second: zero },
  mixed: { first: negative, second: "n + 2" },
  send: { first: negative, payload: "units + 1" },
  delay: { first: negative, delay: "6s" },
  invalid: { saved: "0 - units", first: negative },
  crash: { saved: "units / (units - units)", first: negative },
  denied: { gate: "n == 0", first: negative },
};
const records = {};
function fixture({ tag = "Waiting", gate = "n > 0", first = "n", second = "n + 1", payload = "units", delay = "5s", saved = "units" }) {
  return [
    "module Inventory",
    "version 1",
    "external Stock { send readonly count(units: Nat, timeout: Duration) -> Ready | TimedOut }",
    "states v1 { " + tag + "(Nat) terminal Done }",
    "machine Inventory(units: Nat) uses Stock {",
    "  init() => { send Stock.count(" + payload + ", timeout: 2s) enter " + tag + "(" + saved + ") }",
    "  state " + tag + "(n) after " + delay + " => Expire {",
    "    on Expire => enter Done",
    "    on Stock.count::{Ready | TimedOut} => enter Done",
    "  }",
    "}",
    "view v1 -> Nat { " + tag + "(n) => " + first + " Done => 0 }",
    "view v2 -> Int { " + tag + "(n) => " + second + " Done => 0 }",
    "contract { enforce rule on Stock.count(n) => " + gate + " }",
  ].join("\n");
}
function result(fn) {
  try { return { value: fn() }; }
  catch (error) { return { failed: error.name, message: error.message }; }
}
for (const [name, options] of Object.entries(cases)) {
  const file = resolve(dir, name + ".gamma");
  writeFileSync(file, fixture(options));
  const { bindings: { inventoryMachine: m, inventoryViews: views } } = await compile(exe, file);
  const db = new SqliteGammaStore({ dbPath: resolve(dir, name + ".db"), bootId: name, nowMs: () => 0 });
  try {
    const init = result(() => { db.createInstance(m, "one", { units: 100 }); return true; });
    const saved = db.getState("one");
    const [cmd] = db.db.prepare("SELECT payload_json FROM outbox").all();
    const [timer] = db.db.prepare("SELECT due_at_ms FROM timers").all();
    const card = saved && Object.fromEntries(Object.entries(views).map(([k,f]) => [k, result(() => f(saved.state))]));
    assert.equal(!!saved, !init.failed);
    assert.equal(!!cmd, !!saved);
    assert.equal(!!timer, !!saved);
    records[name] = { file, init, sent: cmd && JSON.parse(cmd.payload_json).units, due: timer?.due_at_ms, card };
  } finally { db.close(); }
}

let total=0;
const counts={};
for (const [x,a] of Object.entries(records)) for (const [y,b] of Object.entries(records)) {
  const label = x + " vs " + y;
  const report = await compare(exe, [a.file,b.file], {depth:0,arguments:1,probes:0,revisits:0}, [], {enforced:true});
  let path, expected;
  if (a.init.failed === "ContractError" || b.init.failed === "ContractError") {
    if (a.init.failed && b.init.failed) expected="unverified";
    else path="enforcement";
  } else if (a.init.failed || b.init.failed) {
    if (same(a.init,b.init)) expected="unverified";
    else path="decision";
  } else if (a.sent !== b.sent) path="pending[0].payload.units";
  else if (a.due !== b.due) path="timers[0].due";
  else if (!same(a.card,b.card)) {
    const publicKey = report.change?.path?.split(".")[1];
    assert.ok(publicKey && !same(a.card[publicKey],b.card[publicKey]),label + " needs real view delta");
    const left = a.card[publicKey], right=b.card[publicKey];
    const actual = [report.change.before,report.change.after];
    assert.deepEqual(actual,left.failed || right.failed ? [left,right] : [left.value,right.value],label);
    path="views."+publicKey;
  } else expected=Object.values(a.card).some(r=>r.failed)?"unverified":"sampled";
  const expectedStatus=path?"changed":expected;
  assert.equal(report.status,expectedStatus,label+" "+JSON.stringify(report.change??report.error));
  assert.equal(report.change?.path,path,label);
  if (path) assert.equal(report.change.replayed,true,label);
  if ((path?.startsWith("pending") || path?.startsWith("timers")) && !same(a.card,b.card)) {
    assert.ok(report.change.publicChange?.path?.startsWith("views."),label+" lost public view");
  }
  const key=path??expected;
  counts[key]=(counts[key]??0)+1;
  total++;
}
console.log("Matched SQLite on", total, "ordered pairs.", counts);

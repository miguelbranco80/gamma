// Known examples for the text given to a maintainer at review time.
// Keep the first blind evaluation and its recording scripts unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { invoke } from "../automatic/bare.mjs";
import { subjects } from "./subjects.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function review(t, id, mode = "compare") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-read-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { source, previous } = subjects.find(c => c.id === id);
  writeFileSync(join(dir, "before.gamma"), previous);
  writeFileSync(join(dir, "app.gamma"), source);
  const args = mode === "compare" ? ["before.gamma", "app.gamma"] : ["app.gamma", "--recover"];
  const run = invoke(dir, gamma, ["review", ...args]);
  assert.equal(run.status, mode === "compare" ? 1 : 0, run.stdout);
  return run.stdout;
}

test("the comparison tells the maintainer the instant and field that changed", t => {
  const boundary = review(t, "appointment/strict-cutoff");
  assert.match(boundary, /views.v1.status "no-show" → "checked-in"/);
  assert.match(boundary, /3s CheckIn/);
  assert.match(boundary, /Expired L\d+ · Clock test changed from >= to >/);
  assert.doesNotMatch(boundary, /equivalence unverified/);
  const alarm = review(t, "badge/early-print");
  assert.match(alarm, /Alarm due 7s from start → 6s from start/);
  assert.match(alarm, /0ms Press.proof::Ready #1 "value-1"/);
});

test("the received value can be compared with the actual new public answer", t => {
  const answer = review(t, "badge/wrong-answer");
  assert.match(answer, /"Badge value-1" → "Badge issued"/);
  assert.match(answer, /7s Press.print::Printed #2 "value-1"/);
  const input = review(t, "reserve/wrong-slot");
  assert.match(input, /Calendar.lookup pending\[0\].payload.slot "slot-1" → "room-1"/);
  assert.match(input, /"room":"room-1","slot":"slot-1"/);
});

test("the printer can issue a second write or only suffer a duplicate delivery", t => {
  const duplicate = review(t, "badge/retry-after-loss", "recover");
  assert.match(duplicate, /Repeated writes after restart on Press.print. One example per method/);
  assert.match(duplicate, /Crash after a recipient commit at Press.print → Press.print::UncertainCrash .*send Press.print again/);
  assert.match(duplicate, /2 ordinary records, 1 with exact deduplication/);
  const correct = review(t, "badge/unchanged", "recover");
  assert.match(correct, /No repeated write by the program in these samples/);
  assert.match(correct, /one extra copy produced 2 ordinary records/);
  assert.match(correct, /Cooling schedules Dry after 7s/);
  assert.match(correct, /Recovery gap · No committed input replay for Refresh/);
  const receipt = review(t, "badge/receipt-owner", "recover");
  assert.match(receipt, /Press.print .*"order":"order-1".* at 7000 ms/);
  assert.match(receipt, /After restart .*Press.receipt .*"order":"person-1"/);
  assert.match(receipt, /One recovery owner. Replies and recipients are simulated/);
});

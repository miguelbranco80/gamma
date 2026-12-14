import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDispatch } from "./generated.ts";
import { createAdapters } from "./adapters.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "parcel-test-"));
  const db = join(dir, "jobs.sqlite");
  let prints = 0;
  async function run(callback) {
    const desk = createAdapters({ db });
    const send = desk.externals.Desk.issue;
    desk.externals.Desk.issue = (...args) => { prints++; return send(...args); };
    const service = openDispatch({ db, externals: desk.externals });
    try { await callback(service, service.for("shop")); }
    finally { await service.close(); desk.close(); }
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function labels() {
    const reader = new DatabaseSync(db + ".desk.sqlite", { readOnly: true });
    try { return reader.prepare("SELECT parcel FROM labels").all().map(row => row.parcel); }
    finally { reader.close(); }
  }
  return { run, labels, prints: () => prints };
}

test("losing a reply and restarting still issues one label", async t => {
  const { run, labels, prints } = fixture(t);
  await run(async (service, shop) => {
    const ticket = shop.submit("7", { parcel: "P42" });
    await service.step();
    await service.step();
    assert.equal(ticket.status("v1"), "Looking up label");
    assert.equal(ticket.cancel(), false);
  });
  assert.deepEqual(labels(), ["P42"]);
  await run(async (service, shop) => {
    const ticket = shop.resume("7");
    await service.step();
    assert.equal(ticket.status("v1"), "Label P42");
    assert.equal(shop.submit("7", { parcel: "P42" }).status("v1"), "Label P42");
    assert.throws(() => shop.submit("7", { parcel: "other" }), { name: "RequestConflictError" });
  });
  assert.equal(prints(), 1);
  assert.deepEqual(labels(), ["P42"]);
});

test("unknown and cancelled parcels never get labels", async t => {
  const { run, labels, prints } = fixture(t);
  await run(async (service, shop) => {
    const missing = shop.submit("8", { parcel: "unknown" });
    const cancelled = shop.submit("9", { parcel: "P42" });
    assert.equal(cancelled.cancel(), true);
    await service.step();
    await service.step();
    assert.equal(missing.status("v1"), "Unknown parcel");
    assert.equal(cancelled.status("v1"), "Cancelled");
  });
  assert.equal(prints(), 0);
  assert.deepEqual(labels(), []);
});

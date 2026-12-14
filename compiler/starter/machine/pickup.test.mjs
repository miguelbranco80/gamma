import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPickup, pickupViews } from "./generated.ts";

test("collecting before arrival has no effect on the parcel", async () => {
  const client = createPickup({ db: ":memory:", externals: {} });
  try {
    client.create("P", {});
    const result = client.collect("P");
    assert.equal(result.accepted, true);
    assert.equal(pickupViews.v1(result.state), "In transit");
  } finally {
    await client.close();
  }
});

test("the first shelf survives a restart and a second arrival", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pickup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const opts = { db: join(dir, "desk.sqlite"), externals: {} };
  const receiving = createPickup(opts);
  try {
    receiving.create("P", {});
    receiving.arrive("P", { shelf: "B12" });
  } finally {
    await receiving.close();
  }

  const counter = createPickup(opts);
  try {
    counter.arrive("P", { shelf: "Z99" });
    assert.equal(pickupViews.v1(counter.get("P").state), "B12");
    assert.equal(pickupViews.v1(counter.collect("P").state), "Collected");
  } finally {
    await counter.close();
  }
});

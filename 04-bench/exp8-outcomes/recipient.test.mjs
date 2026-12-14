import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { install, writer } from "./recipient.mjs";

const a = { id: "case-1", cents: 4200 };
const b = { id: "case-2", cents: 4200 };
const orders = [{ operation: "a", body: a }, { operation: "b", body: b }];

if (!isMainThread) {
  const db = new DatabaseSync(workerData.file);
  const post = writer(db);
  parentPort.postMessage("ready");
  parentPort.once("message", () => {
    parentPort.postMessage(post("a", workerData.body));
    db.close();
  });
} else {
  test("another valid payment cannot be substituted before or after a successful debit", () => {
    const db = new DatabaseSync(":memory:");
    try {
      install(db, orders);
      const post = writer(db);
      assert.equal(post("a", b), null);
      assert.equal(post("unknown", a), null);
      assert.equal(post("a", { ...a, cents: 1 }), null);
      assert.equal(db.prepare("SELECT count(*) AS n FROM entries").get().n, 0);
      const receipt = post("a", a);
      assert.equal(receipt, "receipt-1");
      assert.equal(post("a", b), null);
      assert.equal(post("a", { cents: 4200, id: "case-1" }), receipt);
      assert.equal(post("b", b), "receipt-2");
      assert.equal(db.prepare("SELECT count(*) AS n FROM entries").get().n, 2);
    } finally { db.close(); }
  });

  test("constraints still reject a direct duplicate or mismatched insert", () => {
    const db = new DatabaseSync(":memory:");
    try {
      install(db, orders);
      const post = writer(db);
      const insert = db.prepare("INSERT INTO entries(operation, body) VALUES (?, ?)");
      assert.throws(() => insert.run("a", JSON.stringify(b)), /FOREIGN KEY/);
      post("a", a);
      assert.throws(() => insert.run("a", JSON.stringify(a)), /UNIQUE/);
    } finally { db.close(); }
  });

  test("six identical requests and two conflicting ones race on eight connections", { timeout: 20000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "gamma-race-"));
    const file = join(dir, "recipient.sqlite");
    const db = new DatabaseSync(file);
    const workers = [];
    try {
      install(db, orders);
      const ready = [a, a, b, a, a, b, a, a].map(body => {
        const w = new Worker(import.meta.filename, { workerData: { file, body } });
        workers.push(w);
        return once(w, "message");
      });
      for (const [msg] of await Promise.all(ready)) assert.equal(msg, "ready");
      const replies = workers.map(w => once(w, "message").then(([r]) => r));
      for (const w of workers) w.postMessage("go");
      const r = "receipt-1";
      assert.deepEqual(await Promise.all(replies), [r, r, null, r, r, null, r, r]);
      assert.deepEqual(db.prepare("SELECT body FROM entries").all().map(row => JSON.parse(row.body)), [a]);
    } finally {
      await Promise.all(workers.map(w => w.terminate()));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

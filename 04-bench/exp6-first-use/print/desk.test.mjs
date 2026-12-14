import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openPrintJob } from "./generated.ts";
import { createAdapters, spoolFile } from "./adapters.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(import.meta.dirname, ".job-test-"));
  const db = join(dir, "jobs.sqlite");
  const spool = db + ".spool";
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const writes = [];
  const reads = [];
  function files() { return readdirSync(spool).map(name => join(spool, name)); }
  function records() { return files().map(path => JSON.parse(readFileSync(path, "utf8"))); }
  async function run(callback, dropReply = false) {
    const { externals } = createAdapters({ db, dropReply });
    const { create, inspect } = externals.Spool;
    externals.Spool.create = async request => { writes.push(request); return create(request); };
    externals.Spool.inspect = async request => { reads.push(request); return inspect(request); };
    const service = openPrintJob({ db, externals });
    try { await callback(service, service.for("shop")); }
    finally { await service.close(); }
  }
  return { db, spool, files, records, writes, reads, run };
}

test("a lost acknowledgment is recovered by lookup after restart with exactly one create", async t => {
  const f = fixture(t);
  const content = "Print\nÉté 🎨";
  await f.run(async (service, shop) => {
    const ticket = shop.submit("7", { content });
    assert.equal(ticket.status("v1"), "Checking spool");
    await service.step();
    assert.equal(ticket.status("v1"), "Writing job");
    await service.step();
    assert.equal(ticket.status("v1"), "Checking receipt");
    assert.equal(ticket.cancel(), false);
  }, true);
  assert.deepEqual(f.records(), [{ key: f.reads[0].key, content }]);
  const inode = statSync(f.files()[0]).ino;
  await f.run(async (service, shop) => {
    const ticket = shop.resume("7");
    assert.equal(ticket.status("v1"), "Checking receipt");
    await service.step();
    assert.equal(ticket.status("v1"), "Queued");
    assert.equal(shop.submit("7", { content }).status("v1"), "Queued");
    assert.throws(() => shop.submit("7", { content: "wrong" }), { name: "RequestConflictError" });
  });
  assert.equal(f.writes.length, 1);
  assert.equal(f.reads.length, 2);
  assert.equal(statSync(f.files()[0]).ino, inode);
  assert.deepEqual(f.records(), [{ key: f.reads[0].key, content }]);
});

test("two shops can use the same order ID without sharing a file", async t => {
  const f = fixture(t);
  await f.run(async (service, shop) => {
    for (const [account, content] of [[shop, "one"], [service.for("kiosk"), "two"]]) {
      const ticket = account.submit("../order", { content });
      await service.step();
      await service.step();
      assert.equal(ticket.status("v1"), "Queued");
    }
  });
  assert.deepEqual(f.records().map(job => job.content).sort(), ["one", "two"]);
  assert.notEqual(f.records()[0].key, f.records()[1].key);
  assert.ok(readdirSync(f.spool).every(name => /^[a-f0-9]{64}\.job$/.test(name)));
});

test("a file that appears after the preflight check is never replaced", async t => {
  const f = fixture(t);
  await f.run(async (service, shop) => {
    const ticket = shop.submit("14", { content: "my flyer" });
    await service.step();
    const path = spoolFile(f.db, f.reads[0].key);
    const other = JSON.stringify({ key: "another order", content: "my flyer" });
    writeFileSync(path, other, { flag: "wx" });
    await service.step();
    assert.equal(ticket.status("v1"), "Checking receipt");
    await service.step();
    assert.equal(ticket.status("v1"), "Conflict");
    assert.equal(readFileSync(path, "utf8"), other);
    assert.deepEqual(f.files(), [path]);
  });
  assert.equal(f.writes.length, 1);
});

test("a competing order with the same key but different content is a conflict", async t => {
  const f = fixture(t);
  await f.run(async (service, shop) => {
    const ticket = shop.submit("30", { content: "my flyer" });
    await service.step();
    const key = f.reads[0].key;
    const path = spoolFile(f.db, key);
    const other = { key, content: "letterhead" };
    writeFileSync(path, JSON.stringify(other), { flag: "wx" });
    await service.step();
    await service.step();
    assert.equal(ticket.status("v1"), "Conflict");
    assert.deepEqual(f.records(), [other]);
  });
});

test("a cancelled ticket and empty content produce no job", async t => {
  const f = fixture(t);
  await f.run(async (service, shop) => {
    assert.throws(() => shop.submit("99", { content: "" }), { name: "RefinementError" });
    const ticket = shop.submit("88", { content: "brochure" });
    assert.equal(ticket.cancel(), true);
    await service.step();
    assert.equal(ticket.status("v1"), "Cancelled");
    assert.deepEqual(f.files(), []);
  });
  assert.equal(f.writes.length, 0);
});

test("the JSON CLI recovers from a lost acknowledgment in a new process", t => {
  const f = fixture(t);
  const order = { scope: "shop", id: "11" };
  const status = { op: "status", ...order, view: "v1" };
  const step = { op: "step" };
  function session(commands) {
    const result = spawnSync("gamma", ["run", "main.gamma", "--db", f.db, "--adapters", "adapters.mjs", "--manual"], {
      cwd: import.meta.dirname, encoding: "utf8", timeout: 10000,
      env: { ...process.env, GAMMA_DROP_REPLY: "1" },
      input: commands.map(cmd => JSON.stringify(cmd)).join("\n") + "\n",
    });
    assert.equal(result.status, 0, result.stderr);
    const [ready, ...replies] = result.stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(ready, { ready: true, views: ["v1"] });
    assert.equal(replies.length, commands.length);
    for (const reply of replies) assert.equal(reply.ok, true, JSON.stringify(reply));
    return replies.at(-1).value;
  }
  const submit = { op: "submit", ...order, args: { content: "Hello!" } };
  assert.equal(session([submit, step, step, status]), "Checking receipt");
  assert.deepEqual(f.records().map(job => job.content), ["Hello!"]);
  const inode = statSync(f.files()[0]).ino;
  assert.equal(session([step, status]), "Queued");
  assert.equal(f.files().length, 1);
  assert.equal(statSync(f.files()[0]).ino, inode);
});

test("when evidence is late, only the lookup repeats", async t => {
  const f = fixture(t);
  await f.run(async (service, shop) => {
    const ticket = shop.submit("41", { content: "proof" });
    await service.step();
    await service.step();
    assert.equal(ticket.status("v1"), "Checking receipt");
  }, true);
  // Simulate an observation gap without changing the stored spool file.
  const { externals } = createAdapters({ db: f.db });
  const originalRead = externals.Spool.inspect;
  let lookups = 0;
  externals.Spool.inspect = async request => {
    lookups++;
    if (lookups === 1) return { tag: "Empty" };
    if (lookups === 2) return { tag: "TimedOut" };
    return originalRead(request);
  };
  let writes = 0;
  const originalWrite = externals.Spool.create;
  externals.Spool.create = async request => { writes++; return originalWrite(request); };
  const service = openPrintJob({ db: f.db, externals });
  try {
    const ticket = service.for("shop").resume("41");
    for (const expected of ["Checking receipt", "Checking receipt", "Queued"]) {
      await service.step();
      assert.equal(ticket.status("v1"), expected);
    }
  } finally { await service.close(); }
  assert.equal(lookups, 3);
  assert.equal(f.writes.length + writes, 1);
  assert.equal(f.files().length, 1);
});

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { guardHistories } from "../../../compiler/bin/model/guard-history.mjs";
import { compareGuards, printGuards } from "../../../compiler/bin/model/guard-review.mjs";
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { stripped } from "../bare.mjs";

const root = resolve(import.meta.dirname, "../../.."), gamma = join(root, "compiler/bin/gamma");
const folder = "04-bench/exp5-publish";
const current = name => join(root, folder, name + ".gamma");

test("reopen before the caller hands off, without inventing local evidence", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-peer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = name => join(dir, name + ".gamma");
  for (const name of ["publish", "protocol"]) writeFileSync(file(name), stripped(folder + "/" + name + ".gamma"));
  const files = [file("publish"), current("publish")];
  const e = { compatibility: { status: "compatible" } };
  await compareGuards(gamma, files, e);
  assert.equal(e.guardAdmission.status, "loss");
  assert.deepEqual(e.guardProvenance.checks.map(c => c.status), ["preserved", "open"]);
  assert.match(e.guardHistories.error, /No matching local peer/);
  assert.deepEqual(e.guardHistories.witnesses, []);

  // Only the previous release's peer is in scope, even with a different
  // implementation adjacent to the candidate. Hold that peer fixed.
  writeFileSync(file("indexer"), stripped(folder + "/indexer.gamma"));
  const report = e.guardHistories = await guardHistories(gamma, files, e.guardAdmission);
  const [{ bindings: old }, { bindings: next }, { bindings: peer, digest }] =
    await Promise.all([...files, file("indexer")].map(f => compile(gamma, f)));
  assert.equal(report.local.writer.compiled, digest);
  assert.equal(report.status, "changed");
  assert.deepEqual(report.witnesses.map(w => w.command.status), ["Pending", "Dispatched"]);
  for (const w of report.witnesses) {
    assert(w.replayed);
    assert.equal(w.event.kind, "Objects.inspect::Present");
    assert.notEqual(w.event.payload, w.command.payload.blob);
    assert.equal(w.before.state, "Committing");
    assert.deepEqual(w.before.queued, [{ operation: "Catalog.publish", subject: { ...w.context, blob: w.event.payload } }]);
    assert.equal(w.after.state, "Inspecting");
    assert.equal(w.after.status, "Dispatched");
    assert.deepEqual(w.after.queued, []);
    assert.match(w.after.message, /inspect_result/);
  }
  const lines = [];
  printGuards(e, JSON.stringify, s => lines.push(s));
  assert.match(lines.join("\n"), /Only the previous build queued Catalog.publish/);

  // Independent example using the public pump. A correct adapter advances
  // both copies. A single wrong digest only advances the old one.
  const seed = join(dir, "seed.sqlite");
  const open = (machine, dbPath) => {
    const db = new SqliteGammaStore({ dbPath, bootId: "test", nowMs: () => 0 });
    db.linkWriter(machine, peer.indexerMachine, () => assert.fail("unexpected local answer"));
    return db;
  };
  const db = open(old.publishMachine, seed);
  const init = { operation: "7", channel: "photos", base: "rev-2", blob: "abc" };
  try { createRunner(old.publishMachine, db, {}).create("example", init); }
  finally { db.close(); }
  for (const build of [old, next]) for (const blob of ["abc", "def"]) {
    const machine = build.publishMachine;
    const copy = join(dir, (build === old ? "old" : "next") + "-" + blob + ".sqlite");
    copyFileSync(seed, copy);
    const store = open(machine, copy);
    try {
      store.upgrade(machine);
      const runner = createRunner(machine, store, { execSend: () => ({ tag: "Present", value: blob }) });
      const rejected = build === next && blob !== init.blob;
      if (rejected) await assert.rejects(runner.pump("example"), /inspect_result/);
      else await runner.pump("example");
      const queued = store.db.prepare("SELECT subject_json FROM local_calls").all();
      assert.deepEqual(queued.map(r => JSON.parse(r.subject_json)), rejected ? [] : [{ ...init, blob }]);
      assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, rejected ? "Dispatched" : "Settled");
    } finally { store.close(); }
  }
});

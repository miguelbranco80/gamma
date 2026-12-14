import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RequestConflictError } from "@gamma/runtime";
import { Archive, EMPTY } from "./archive.ts";
import { adapters } from "./adapters.ts";
import { indexerProgram } from "./generated/indexer.ts";
import { openPublish } from "./generated/publish.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "gamma publisher "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = Archive.init(root);
  const db = join(root, "tickets.sqlite");
  const io = adapters(archive);
  const open = () => openPublish({ db, writer: indexerProgram, ...io });
  return { root, archive, db, io, open };
}

async function drain(service: ReturnType<ReturnType<typeof setup>["open"]>) {
  for (let round = 0; round < 20; round++) {
    service.flush();
    if (await service.step() === 0) return;
  }
  assert.fail("unexpected livelock");
}

for (const window of ["before", "after"]) {
  test("SIGKILL " + window + " Git commits the first of two edits", async t => {
    const { root, archive, db, io, open } = setup(t);
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "crash.ts"), root, window],
      { timeout: 15_000, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.signal, "SIGKILL", result.stderr);
    const before = archive.head("notes");
    assert.equal(before === EMPTY, window === "before");
    const inspect = new DatabaseSync(db, { readOnly: true });
    t.after(() => inspect.close());
    const sent = inspect.prepare("SELECT payload_json FROM outbox WHERE status='Dispatched' AND kind='Repository.apply'").get();
    assert.ok(sent);
    const { edit, observed, accept } = JSON.parse(String(sent.payload_json));
    const writes: string[] = [];
    const apply = io.externals.Repository.apply;
    io.externals.Repository.apply = async (args, ctx) => {
      writes.push(args.edit.operation);
      return apply(args, ctx);
    };
    const service = open();
    try {
      const a = service.for("A").resume("1"), b = service.for("B").resume("1");
      assert.equal(a.cancel(), false);
      assert.equal(b.cancel(), false);
      assert.equal(service.flush(), false);
      await drain(service);
      const published = archive.head("notes");
      assert.notEqual(published, EMPTY);
      const revision = { tag: "Some", value: published };
      assert.deepEqual(a.status("v1"), { status: "Published", revision });
      assert.deepEqual(b.status("v1"), { status: "Conflict", revision });
      if (window === "after") assert.equal(published, before);
      assert.deepEqual(writes, window === "after" ? ['["B","1"]'] : ['["A","1"]', '["B","1"]']);
      // A very late original request must recover its own result, even after B's decision.
      assert.equal(archive.apply(edit, observed, accept), "Stored");
      assert.equal(execFileSync("git", ["--git-dir=" + archive.dir, "rev-list", "--count", "HEAD"]).toString().trim(), "2");
      assert.equal(archive.read("notes").toString(), "A");
      assert.equal(inspect.prepare("SELECT COUNT(*) AS n FROM local_calls WHERE answer_json IS NOT NULL").get()!.n, 2);
    } finally { await service.close(); }
  });
}

test("missing content, cancellation and a changed request leave the repository alone", async t => {
  const { archive, open } = setup(t);
  const service = open();
  try {
    const client = service.for("A");
    const edit = { channel: "notes", base: EMPTY, blob: "f".repeat(40) };
    const missing = client.submit("1", edit);
    const cancelled = client.submit("2", { ...edit, blob: archive.stage(Buffer.from("ignored")) });
    assert.ok(cancelled.cancel());
    assert.throws(() => client.submit("1", { ...edit, channel: "another" }), RequestConflictError);
    await drain(service);
    assert.equal(missing.status("v1").status, "Missing");
    assert.equal(cancelled.status("v1").status, "Cancelled");
    assert.equal(archive.head(edit.channel), EMPTY);
  } finally { await service.close(); }
});

test("a retargeted worker command cannot publish to another channel, even after reopening", async t => {
  const { archive, db, open } = setup(t);
  const service = open();
  const inspect = new DatabaseSync(db);
  t.after(() => inspect.close());
  const change = inspect.prepare("UPDATE outbox SET payload_json=json_set(payload_json, '$.edit.channel', ?) " +
    "WHERE kind='Repository.apply' AND status='Pending'");
  try {
    service.for("A").submit("1", { channel: "guide", base: EMPTY, blob: archive.stage(Buffer.from("edition")) });
    await service.step();
    assert.ok(service.flush());
    await service.step();
    assert.equal(change.run("other").changes, 1);
    await assert.rejects(service.step(), /Contract write_queued/);
    assert.equal(archive.head("guide"), EMPTY);
    assert.equal(archive.head("other"), EMPTY);
  } finally { await service.close(); }
  assert.throws(open, /Contract write_queued/);
  assert.equal(change.run("guide").changes, 1);
  const recovered = open();
  try {
    await drain(recovered);
    assert.equal(recovered.for("A").resume("1").status("v1").status, "Published");
    assert.equal(archive.read("guide").toString(), "edition");
    assert.equal(archive.head("other"), EMPTY);
  } finally { await recovered.close(); }
});

for (const confirm of [true, false]) {
  test("a plausible second winner " + (confirm ? "needs the Git decision" : "passes with a trusting adapter"), async t => {
    const { db, archive, io, open } = setup(t);
    const edit = { channel: "notes", base: EMPTY, blob: archive.stage(Buffer.from("identical")) };
    const find = io.externals.Repository.find;
    let invented = 0;
    io.externals.Repository.find = async (args, ctx) => {
      const result = await find(args, ctx);
      if (result.tag !== "Known" || result.value.accepted) return result;
      invented++;
      // The bytes, operation and winner's revision all exist. Only the
      // decision in the repository can disprove this particular answer.
      return { tag: "Known", value: { ...result.value, previous: EMPTY, accepted: true } };
    };
    if (!confirm) io.verify = () => true;
    const service = open();
    try {
      const a = service.for("A").submit("1", edit);
      const b = service.for("B").submit("1", edit);
      if (confirm) await assert.rejects(drain(service), /Unconfirmed local evidence/);
      else await drain(service);
      assert.equal(invented, 1);
      assert.equal(a.status("v1").status, "Published");
      assert.equal(b.status("v1").status, confirm ? "Pending" : "Published");
      assert.equal(archive.find({ operation: '["B","1"]', ...edit })?.accepted, false);
      const inspect = new DatabaseSync(db, { readOnly: true });
      try {
        assert.equal(inspect.prepare("SELECT COUNT(*) AS n FROM local_calls WHERE answer_json IS NOT NULL").get()!.n, confirm ? 1 : 2);
      } finally { inspect.close(); }
    } finally { await service.close(); }
    if (confirm) {
      const restored = openPublish({ db, writer: indexerProgram, ...adapters(archive) });
      try {
        await drain(restored);
        const b = restored.for("B").resume("1");
        assert.deepEqual(b.status("v1"), { status: "Conflict", revision: { tag: "Some", value: archive.head("notes") } });
      } finally { await restored.close(); }
    }
  });
}

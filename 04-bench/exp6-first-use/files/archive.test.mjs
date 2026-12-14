import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { initialize, withArchive } from "./archive.mjs";
import { createVault, snapshot } from "./adapters.mjs";

const app = import.meta.dirname;
const bytes = Buffer.from([0, 255, 248, 1, 65, 13, 10, 0]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const id = "ticket-7";

function fixture(t) {
  const dir = mkdtempSync(join(app, ".archive-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "private");
  const source = join(dir, "sample with spaces");
  writeFileSync(source, bytes);
  const files = join(home, "files");
  const target = join(files, id + ".bin");
  const offline = join(dir, "offline");
  function node(expected, ...args) {
    const child = spawnSync(process.execPath, args, {
      cwd: app, encoding: "utf8", timeout: 15000,
      env: { ...process.env, ARCHIVE_HOME: home, SOURCE: source },
    });
    assert.ifError(child.error);
    assert.equal(child.status, expected, child.stdout + child.stderr);
    return child;
  }
  const cli = (code, ...args) => node(code, "archive.mjs", ...args);
  const status = () => JSON.parse(cli(0, "status", id).stdout);
  const create = client => client.create(id, { id, ...snapshot(source) });
  const vault = createVault(home);
  return { dir, home, source, files, target, offline, node, cli, status, create, vault };
}

test("CLI saves exact binary bytes, reopens identical tickets and refuses a changed body", t => {
  const f = fixture(t);
  f.cli(0, "init");
  f.cli(0, "put", id, f.source);
  assert.deepEqual(f.status(), { id, phase: "archived", digest: sha256, target: f.target });
  assert.deepEqual(readFileSync(f.target), bytes);
  const before = statSync(f.target);
  f.cli(0, "put", id, f.source);
  assert.equal(statSync(f.target).ino, before.ino);
  writeFileSync(f.source, "changed");
  assert.match(f.cli(2, "put", id, f.source).stderr, /different bytes/);
  assert.deepEqual(readFileSync(f.target), bytes);
  assert.equal(JSON.parse(f.cli(0, "check", id).stdout).verified, true);
  assert.deepEqual(readdirSync(f.files), [id + ".bin"]);
});

test("offline storage keeps the accepted bytes through restart and source deletion", t => {
  const f = fixture(t);
  initialize(f.home);
  renameSync(f.files, f.offline);
  assert.match(f.cli(3, "put", id, f.source).stderr, /Still pending/);
  assert.equal(f.status().phase, "checking");
  writeFileSync(f.source, "wrong request");
  f.cli(2, "put", id, f.source);
  unlinkSync(f.source);
  f.cli(3, "resume", id);
  renameSync(f.offline, f.files);
  assert.equal(f.status().phase, "checking");
  assert.equal(existsSync(f.target), false);
  f.cli(0, "resume", id);
  assert.deepEqual(readFileSync(f.target), bytes);
});

test("the first check refuses an existing entry even if the bytes match", t => {
  const f = fixture(t);
  initialize(f.home);
  writeFileSync(f.target, bytes);
  const original = statSync(f.target).ino;
  f.cli(2, "put", id, f.source);
  assert.equal(f.status().phase, "conflict");
  assert.equal(statSync(f.target).ino, original);
  unlinkSync(f.target);
  f.cli(2, "resume", id);
  assert.equal(existsSync(f.target), false);
});

test("a competing writer after the vacancy check wins without replacement", async t => {
  const f = fixture(t);
  initialize(f.home);
  await withArchive(f.home, f.vault, async client => {
    f.create(client);
    await client.runner.pump(id);
    assert.equal(client.get(id).state.tag, "Publishing");
  });
  writeFileSync(f.target, "other archive");
  f.cli(2, "resume", id);
  assert.equal(readFileSync(f.target, "utf8"), "other archive");
  assert.deepEqual(readdirSync(f.files), [id + ".bin"]);
});

test("losing a reply after a successful link triggers lookup only on restart", async t => {
  const f = fixture(t);
  initialize(f.home);
  const calls = [];
  const vault = {
    ...f.vault,
    async publish(request) {
      calls.push("publish");
      assert.equal((await f.vault.publish(request)).tag, "Stored");
      return { tag: "TimedOut" };
    },
    async lookup(request) {
      calls.push("lookup");
      return f.vault.lookup(request);
    },
  };
  await withArchive(f.home, vault, async client => {
    f.create(client);
    await client.runner.pump(id);
    await client.runner.pump(id);
  });
  assert.deepEqual(readFileSync(f.target), bytes);
  assert.equal(f.status().phase, "reconciling");
  await withArchive(f.home, vault, async client => {
    await client.runner.pump(id);
    assert.equal(client.get(id).state.tag, "Archived");
  });
  assert.deepEqual(calls, ["publish", "lookup"]);
});

test("the destination goes offline during a write and during recovery", async t => {
  const f = fixture(t);
  initialize(f.home);
  await withArchive(f.home, f.vault, async client => {
    f.create(client);
    await client.runner.pump(id);
    renameSync(f.files, f.offline);
    await client.runner.pump(id);
    assert.equal(client.get(id).state.tag, "Reconciling");
  });
  f.cli(3, "resume", id);
  assert.equal(f.status().phase, "reconciling");
  unlinkSync(f.source);
  renameSync(f.offline, f.files);
  f.cli(0, "resume", id);
  assert.deepEqual(readFileSync(f.target), bytes);
});

// A child dies inside the transport, before Gamma can settle the outbox claim.
// No timeout result is fabricated and no close hook runs.
function crash(f, afterWrite) {
  initialize(f.home);
  f.node(73, "--input-type=module", "--eval", `
    import { withArchive } from "./archive.mjs";
    import { createVault, snapshot } from "./adapters.mjs";
    const home = process.env.ARCHIVE_HOME;
    const id = "ticket-7";
    const disk = createVault(home);
    const vault = { ...disk, async publish(request) {
      if (${afterWrite} && (await disk.publish(request)).tag !== "Stored") process.exit(72);
      process.exit(73);
    }};
    await withArchive(home, vault, async client => {
      client.create(id, { id, ...snapshot(process.env.SOURCE) });
      await client.runner.pump(id);
      await client.runner.pump(id);
    });
  `);
  unlinkSync(f.source);
  assert.equal(existsSync(f.target), afterWrite);
}

for (const afterWrite of [false, true]) {
  test("process exits inside publish " + (afterWrite ? "after" : "before") + " linking", async t => {
    const f = fixture(t);
    crash(f, afterWrite);
    const calls = [];
    const vault = {
      ...f.vault,
      async publish(request) {
        calls.push("publish");
        return f.vault.publish(request);
      },
      async lookup(request) {
        calls.push("lookup");
        return f.vault.lookup(request);
      },
    };
    await withArchive(f.home, vault, async client => {
      for (let i = 0; i < 5 && client.get(id).state.tag !== "Archived"; i++) {
        await client.runner.pump(id);
      }
      assert.equal(client.get(id).state.tag, "Archived");
    });
    assert.deepEqual(calls, afterWrite ? ["lookup"] : ["lookup", "publish"]);
    assert.deepEqual(readFileSync(f.target), bytes);
  });
}

test("uncertain publication followed by unrelated bytes becomes a durable conflict", t => {
  const f = fixture(t);
  crash(f, false);
  writeFileSync(f.target, "something else");
  f.cli(2, "resume", id);
  assert.equal(f.status().phase, "conflict");
  assert.equal(readFileSync(f.target, "utf8"), "something else");
});

test("runtime contract rejects a false digest and reopens for reconciliation", async t => {
  const f = fixture(t);
  initialize(f.home);
  const vault = { ...f.vault, async publish(request) {
    await f.vault.publish(request);
    return { tag: "Stored", value: "false-receipt" };
  }};
  await withArchive(f.home, vault, async client => {
    f.create(client);
    await client.runner.pump(id);
    await assert.rejects(client.runner.pump(id), { name: "ContractError" });
    assert.equal(client.get(id).state.tag, "Publishing");
  });
  f.cli(0, "resume", id);
  assert.equal(f.status().phase, "archived");
  assert.deepEqual(readFileSync(f.target), bytes);
});

test("zero bytes, later damage, and deletion are distinguished", t => {
  const f = fixture(t);
  initialize(f.home);
  writeFileSync(f.source, Buffer.alloc(0));
  f.cli(0, "put", id, f.source);
  assert.equal(statSync(f.target).size, 0);
  f.cli(0, "check", id);
  writeFileSync(f.target, "corrupt");
  assert.match(f.cli(4, "check", id).stderr, /Different/);
  f.cli(4, "put", id, f.source);
  assert.equal(readFileSync(f.target, "utf8"), "corrupt");
  unlinkSync(f.target);
  assert.match(f.cli(4, "check", id).stderr, /Absent/);
  f.cli(4, "resume", id);
  assert.equal(existsSync(f.target), false);
  assert.equal(f.status().phase, "archived");
});

test("bad requests create no file, and existing symlinks stay untouched", t => {
  const f = fixture(t);
  initialize(f.home);
  f.cli(1, "put", "../escape", f.source);
  f.cli(1, "put", id, f.dir);
  f.cli(1, "put", id, f.source + ".missing");
  writeFileSync(f.source, Buffer.alloc(4 * 1024 * 1024 + 1));
  f.cli(1, "put", id, f.source);
  f.cli(1, "status", id);
  assert.deepEqual(readdirSync(f.files), []);
  writeFileSync(f.source, bytes);
  const elsewhere = join(f.dir, "not-created");
  symlinkSync(elsewhere, f.target);
  f.cli(2, "put", id, f.source);
  assert.equal(existsSync(elsewhere), false);
});

test("a second process cannot take the recovery lock while a client is live", async t => {
  const f = fixture(t);
  initialize(f.home);
  await withArchive(f.home, f.vault, async client => {
    f.create(client);
    assert.match(f.cli(1, "resume", id).stderr, /locked|busy/i);
    assert.equal(client.get(id).state.tag, "Checking");
    assert.equal(existsSync(f.target), false);
  });
  f.cli(0, "resume", id);
  assert.deepEqual(readFileSync(f.target), bytes);
});

test("a false lookup digest cannot count as a recovered write", async t => {
  const f = fixture(t);
  crash(f, true);
  const vault = { ...f.vault, async lookup() {
    return { tag: "Found", value: "false-receipt" };
  }};
  await withArchive(f.home, vault, async client => {
    await assert.rejects(async () => {
      for (let i = 0; i < 3; i++) await client.runner.pump(id);
    }, { name: "ContractError" });
    assert.equal(client.get(id).state.tag, "Reconciling");
  });
  f.cli(0, "resume", id);
  assert.deepEqual(readFileSync(f.target), bytes);
});

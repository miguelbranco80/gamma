import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("publish from Gamma, resume from the CLI, distinguish restored bytes from an old revision", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma publication "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "test.bin");
  const run = (verb: string, ...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "file.ts"), verb, dir, ...args],
      { stdio: ["ignore", "pipe", "pipe"] });
  const head = () => run("head", "Guide").toString().trim();
  const put = (id: string, base: string) => JSON.parse(run("put", "alice", id, "Guide", base, file).toString());
  const original = Buffer.from([0, 1, 254, 255, 10]);
  writeFileSync(file, original);
  run("init");
  assert.equal(head(), "-");
  const blob = run("stage", file).toString().trim();
  const commands = [{ op: "submit", scope: "alice", id: "1", args: { channel: "Guide", base: "-", blob } },
    { op: "step" }, { op: "flush" }, { op: "step" }, { op: "step" }, { op: "step" },
    { op: "status", scope: "alice", id: "1", view: "v1" }];
  const lines = execFileSync(join(import.meta.dirname, "../../compiler/bin/gamma"),
    ["run", "publish.gamma", "--writer", "indexer.gamma", "--db", join(dir, "tickets.sqlite"),
      "--adapters", "adapters.ts", "--manual"], {
      cwd: import.meta.dirname, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      input: commands.map(command => JSON.stringify(command)).join("\n") + "\n",
    }).trim().split("\n").map(line => JSON.parse(line));
  assert.ok(lines[0].ready);
  assert.equal(lines.length, commands.length + 1);
  assert.ok(lines.slice(1).every(r => r.ok), JSON.stringify(lines));
  const first = head();
  assert.match(first, /^[0-9a-f]{40}$/);
  const published = { status: "Published", revision: { tag: "Some", value: first } };
  assert.deepEqual(lines.at(-1).value, published);
  writeFileSync(file, "different");
  assert.equal(put("2", first).status, "Published");
  const second = head();
  writeFileSync(file, original);
  assert.equal(put("3", second).status, "Published");
  const third = head();
  assert.notEqual(third, first);
  assert.deepEqual(run("read", "Guide"), original);
  assert.deepEqual(put("4", first), { status: "Conflict", revision: { tag: "Some", value: third } });
  assert.equal(head(), third);
  assert.deepEqual(put("1", "-"), published);
  assert.deepEqual(JSON.parse(run("resume", "alice", "1").toString()), published);
  assert.equal(head(), third);
});

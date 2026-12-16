import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("installing TLC refuses changed bytes and leaves a different local jar alone", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma tools "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "scripts"));
  const script = join(dir, "scripts/prepare-tlc.mjs");
  copyFileSync(join(import.meta.dirname, "prepare-tlc.mjs"), script);
  const jar = join(dir, "tools/tla2tools.jar");
  const input = join(dir, "archive.jar");
  writeFileSync(input, "partial download");
  function refused() {
    const child = spawnSync(process.execPath, [script], {
      encoding: "utf8", env: { ...process.env, TLC_ARCHIVE: input },
    });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /SHA-256 mismatch/);
  }
  refused();
  assert.equal(existsSync(jar), false);
  writeFileSync(jar, "my version");
  refused();
  assert.equal(readFileSync(jar, "utf8"), "my version");
});

test("source builds cannot replace a local jar or bypass an explicit archive", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma source "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "scripts"));
  const script = join(dir, "scripts/prepare-tlc.mjs");
  copyFileSync(join(import.meta.dirname, "prepare-tlc.mjs"), script);
  const jar = join(dir, "tools/tla2tools.jar");
  const build = archive => spawnSync(process.execPath, [script, "--source"], {
    encoding: "utf8", env: { ...process.env, TLC_ARCHIVE: archive, PATH: "" },
  });
  assert.match(build("archive.jar").stderr, /either --source or TLC_ARCHIVE/);
  assert.equal(existsSync(jar), false);
  assert.match(build("").stderr, /ant failed/);
  assert.equal(existsSync(jar), false);
  writeFileSync(jar, "my version");
  assert.match(build("").stderr, /Refusing to overwrite/);
  assert.equal(readFileSync(jar, "utf8"), "my version");
});

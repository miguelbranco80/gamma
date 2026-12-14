import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

function desk(t) {
  const dir = mkdtempSync(join(import.meta.dirname, "test-library-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, LIBRARY_DB: join(dir, "loans.sqlite") };
  return (args, expected, code = 0, message = "") => {
    const run = spawnSync(process.execPath, ["--no-warnings", "library.mjs", ...args],
      { cwd: import.meta.dirname, env, encoding: "utf8" });
    assert.equal(run.status, code, run.stderr);
    assert.equal(run.stdout.trim(), `${args[1]} — ${expected}`);
    assert.equal(run.stderr.trim(), message);
  };
}

test("loans survive restarts, respect the named hold and keep books separate", t => {
  const run = desk(t);
  run(["hold", "Dune", "Ana Mei"], "Held for Ana Mei");
  run(["hold", "Emma", "René"], "Held for René");
  run(["issue", "Dune", "René"], "Held for Ana Mei", 1,
    "Only the patron on the hold can borrow this book.");
  run(["status", "Dune"], "Held for Ana Mei");
  run(["issue", "Dune", "Ana Mei"], "Issued to Ana Mei");
  run(["status", "Dune"], "Issued to Ana Mei");
  run(["return", "Dune"], "Available");
  run(["status", "Dune"], "Available");
  run(["status", "Emma"], "Held for René");
  run(["hold", "Dune", "Bo"], "Held for Bo");
});

test("rejected requests preserve the original holder and borrower", t => {
  const run = desk(t);
  run(["issue", "A", "Bo"], "Available", 1, "Place a hold before issuing this book.");
  run(["return", "A"], "Available", 1, "This book is already available.");
  run(["hold", "A", "Bo"], "Held for Bo");
  run(["hold", "A", "Ed"], "Held for Bo", 1, "This book already has a hold.");
  run(["return", "A"], "Held for Bo", 1, "This book has not been issued.");
  run(["issue", "A", "Bo"], "Issued to Bo");
  run(["hold", "A", "Ed"], "Issued to Bo", 1, "Wait for this book to be returned.");
  run(["issue", "A", "Ed"], "Issued to Bo", 1, "This book is already on loan.");
  run(["status", "A"], "Issued to Bo");
});

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTlc, tlcSummary } from "../../../../compiler/tlc.mjs";

const dir = mkdtempSync(join(tmpdir(), "gamma-tiny-"));
const jar = resolve(process.env.TLC_JAR ?? join(import.meta.dirname, "../../../../tools/tla2tools.jar"));
try {
  copyFileSync(join(import.meta.dirname, "Tiny.tla"), join(dir, "Tiny.tla"));
  for (const name of ["Constant", "Varying", "Wrong"]) {
    writeFileSync(join(dir, "Tiny.cfg"), "SPECIFICATION Spec\nPROPERTY " + name + "\n");
    const proc = runTlc(["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-cleanup",
      "-config", "Tiny.cfg", "Tiny.tla"], { cwd: dir, encoding: "utf8" });
    assert.ifError(proc.error);
    const log = proc.stdout + proc.stderr;
    const { success, states } = tlcSummary(log, proc.status);
    assert.equal(states, 2, log);
    if (!success) assert.match(log, /Temporal (properties were|property \w+ was) violated/);
    if (name !== "Constant") assert.equal(success, name === "Varying", log);
    console.log(log.split("\n")[0], name, success ? "bounded" : "counterexample");
  }
} finally { rmSync(dir, { recursive: true, force: true }); }

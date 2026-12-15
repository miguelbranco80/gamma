import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTlc, tlcSummary } from "../../../../compiler/tlc.mjs";

const dir = mkdtempSync(join(tmpdir(), "gamma-tiny-"));
const jar = resolve(process.env.TLC_JAR ?? join(import.meta.dirname, "../../../../tools/tla2tools.jar"));
const results = [];
try {
  copyFileSync(join(import.meta.dirname, "Tiny.tla"), join(dir, "Tiny.tla"));
  // Without fairness we can stop at either value. With fairness we must
  // flip infinitely often. No run can satisfy the literal FALSE.
  const cases = {
    Spec: { Constant: true, Varying: true, Wrong: false, BothTrue: true, BothFalse: true,
      Impossible: false, Empty: true, Success: true, Rises: false, Falls: false },
    Fair: { Impossible: false, Rises: true, Falls: true },
  };
  for (const [spec, props] of Object.entries(cases)) {
    for (const [name, expected] of Object.entries(props)) {
      writeFileSync(join(dir, "Tiny.cfg"), "SPECIFICATION " + spec + "\nPROPERTY " + name + "\n");
      const proc = runTlc(["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-fp", "0", "-seed", "1", "-cleanup",
        "-config", "Tiny.cfg", "Tiny.tla"], { cwd: dir, encoding: "utf8" });
      assert.ifError(proc.error);
      const log = proc.stdout + proc.stderr;
      const { success, states } = tlcSummary(log, proc.status);
      assert.equal(states, 2, log);
      if (!success) {
        assert(proc.status !== null && proc.status !== 0);
        assert.match(log, /2 distinct states found, 0 states left on queue/);
        assert.match(log, /Temporal (properties were|property \w+ was) violated/);
      }
      const version = log.split("\n")[0];
      assert.match(version, /^TLC2 Version /);
      results.push({ version, spec, name, expected, success });
      console.log(version, spec, name, success ? "bounded" : "counterexample", success === expected ? "ok" : "mismatch");
    }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 2) + "\n");
assert.deepEqual(results.filter(r => r.success !== r.expected), [], "unexpected temporal verdict");

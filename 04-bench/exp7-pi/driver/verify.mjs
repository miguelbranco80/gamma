import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTlc, tlcSummary } from "../../../compiler/tlc.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../..");
const jar = resolve(process.env.TLC_JAR ?? join(root, "tools/tla2tools.jar"));
const dir = mkdtempSync(join(tmpdir(), "gamma-host-"));
try {
  for (const [file, name] of [["deadline.gamma", "Live_settles"], ["../proposal.gamma", "Live_settles"]]) {
    const report = JSON.parse(execFileSync(join(root, "compiler/bin/gamma"),
      ["verify", file, "--require", name, "--json"], { cwd: here, encoding: "utf8", env: { ...process.env, TLC_JAR: jar } }));
    assert.equal(report.status, "bounded");
    assert.ok(report.claims.some(c => c.name === name && c.status === "bounded"));
    console.log(file, name, report.status, report.distinctStates, "states");
  }

  copyFileSync(join(here, "Host.tla"), join(dir, "Host.tla"));
  for (const [watch, deliver] of [[false, true], [true, true], [true, false]]) {
    const cfg = ["SPECIFICATION Spec", "PROPERTY Progress", "CHECK_DEADLOCK FALSE",
      "CONSTANT WatchClaim = " + String(watch).toUpperCase(),
      "CONSTANT DeliverAlarm = " + String(deliver).toUpperCase()];
    writeFileSync(join(dir, "Host.cfg"), cfg.join("\n") + "\n");
    const check = runTlc(["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-cleanup",
      "-config", "Host.cfg", "Host.tla"], { cwd: dir, encoding: "utf8" });
    assert.ifError(check.error);
    const log = check.stdout + check.stderr;
    const ok = tlcSummary(log, check.status).success;
    if (watch && deliver) assert.ok(ok, log);
    else {
      assert.notEqual(check.status, 0);
      assert.match(log, /Temporal (properties were|property Progress was) violated/);
      assert.match(log, /Stuttering/);
      const last = log.split(/State \d+: /).at(-2);
      assert.match(last, /row = "Lost"/);
      assert.match(last, /due = TRUE/);
      assert.match(last, /scan = FALSE/);
      assert.ok(last.includes("armed = " + (watch ? "TRUE" : "FALSE")));
    }
    console.log("Host", { watch, deliver }, ok ? "bounded" : "stuck at expired lease");
  }
} finally { rmSync(dir, { recursive: true, force: true }); }

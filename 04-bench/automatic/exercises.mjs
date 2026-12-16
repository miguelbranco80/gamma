// Measure sampling and missing coverage on the same isolated sources.
// No real adapters, API calls, example values or policy files are supplied.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { corpus } from "./bare.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { recoveryEquations } from "../../compiler/bin/model/outgoing-recovery.mjs";

assert.equal(process.argv.length, 3, "usage: node exercises.mjs NEW_DIR");
const out = resolve(process.argv[2]);
const bin = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const rows = [];
const configurations = new Map();
for (const { file, sha256 } of corpus(out).filter(e => e.executable)) {
  const run = (cmd, ...paths) => {
    const dir = cmd + "-" + file.replaceAll("/", "_");
    const child = spawnSync(bin, [cmd, ...paths, "--json", "--out", dir],
      { cwd: out, encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    assert.ifError(child.error);
    assert.ok([0, 1, 2].includes(child.status), child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.status === "sampled", child.status === 0);
    return result;
  };
  const cmp = run("compare", file, file);
  const rec = run("recover", file);
  const proof = sourceFacts(bin, join(out, file));
  assert.equal(proof.status, "proved", proof.error);
  assert.equal(proof.outgoing.status, "analyzed", proof.outgoing.error);
  const audit = recoveryEquations(proof, rec);
  if (audit) assert.ok(["sampled","unobserved"].includes(audit.status), file + " " + JSON.stringify(audit));
  if (rec.status === "sampled") {
    assert.ok(["sampled","unobserved"].includes(rec.dispatchMetadata?.status), file);
    assert.ok(["sampled","unobserved"].includes(rec.bodies?.status), file);
    assert.ok(rec.dispatchMetadata.adapter.every(name => rec.dispatchMetadata.outbox.includes(name)), file);
  }
  const row = { file, sha256, audit, bodies:rec.bodies, dispatch:rec.dispatchMetadata, compare: cmp.status, recover: rec.status, steps: cmp.explored?.steps,
    crashes: rec.crashes, replays: rec.redeliveries, gaps: rec.gaps, repeats: rec.programRepeats?.map(w => w.operation),
    comparisonError: cmp.error, recoveryError: rec.message };
  console.log(file, row.compare, row.recover, row.crashes ?? row.recoveryError);
  rows.push(row);
  const key = rec.local ? [rec.local.task.compiled, rec.local.writer.compiled].join("/") : file;
  if (configurations.has(key)) {
    assert.deepEqual(rec.cases, configurations.get(key).cases);
  } else configurations.set(key, { row, cases: rec.cases });
}
writeFileSync(join(out, "results.json"), JSON.stringify(rows, null, 2) + "\n");
for (const key of ["compare", "recover"]) {
  for (const [status, matches] of Object.entries(Object.groupBy(rows, row => row[key]))) {
    console.log(key, status, matches.length);
  }
}
for (const field of ["crashes", "replays"]) console.log(field, rows.reduce((n, r) => n + (r[field] ?? 0), 0));
const audits = rows.filter(r => r.audit?.status === "sampled").map(r => r.audit);
console.log("programs with observed request equations", audits.length, "comparisons", audits.reduce((s,a) => s + a.comparisons, 0));
for (const kind of ["outbox", "local", "adapter", "recipient"]) {
  const n = phase => audits.reduce((s,a) => s + a.observations[kind][phase], 0);
  console.log(kind, n("before"), "before restart,", n("after"), "after");
}
const bodies = rows.filter(r => r.bodies?.status === "sampled").map(r => r.bodies);
console.log("programs with observed bodies", bodies.length, "comparisons", bodies.reduce((s,a) => s + a.comparisons, 0));
for (const kind of ["outbox", "local", "adapter", "recipient"]) {
  const n = phase => bodies.reduce((s,a) => s + a.observations[kind][phase], 0);
  console.log("whole", kind, n("before"), "before restart,", n("after"), "after");
}
const observed = rows.filter(r => r.dispatch?.status === "sampled");
console.log("programs with dispatch observations", observed.length,
  "including cutoffs", observed.filter(r => r.dispatch.withCutoff.length).length,
  "routes summed across entries", observed.reduce((n,r) => n + r.dispatch.outbox.length,0));
console.log("programs with repeated writes", rows.filter(r => r.repeats?.length).length);
const unique = [...configurations.values()].map(c => c.row);
console.log("distinct configurations", unique.length);
console.log("kills", unique.reduce((n, r) => n + r.crashes, 0),
  "rejected", unique.reduce((n, r) => n + r.replays, 0),
  "repeats", unique.filter(r => r.repeats.length).length);
assert.ok(rows.every(r => r.compare !== "changed" && r.recover === "sampled"));

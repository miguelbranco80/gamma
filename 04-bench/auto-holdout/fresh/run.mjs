// Keep independent executions, review output and reader opinions separate.
// Each compiler process receives either one clean file or one release pair.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [mode, path] = process.argv.slice(2);
const gamma = resolve(process.env.GAMMA ?? join(import.meta.dirname, "../../../compiler/bin/gamma"));
const digest = x => createHash("sha256").update(x).digest("hex");
const read = file => readFileSync(file, "utf8");
const root = path ? resolve(path) : undefined;
const apps = ["warehouse", "conference"];
const cases = [], hashes = {};
for (const app of apps) {
  const file = f => new URL(app + "/" + f, import.meta.url);
  const { variants } = await import(file("variants.mjs"));
  const base = read(file("app.gamma"));
  assert.equal(variants[0].source, base);
  assert.equal(variants[0].group, "control");
  hashes[app] = { cases: digest(JSON.stringify(variants)), oracle: digest(read(file("oracle.mjs"))) };
  for (const { id, group, expected, source } of variants) {
    assert.ok(["control", "fault", "change"].includes(group));
    assert.equal(group === "fault", typeof expected === "string" && expected.length > 0);
    if (group !== "fault") assert.equal(expected, null);
    assert.doesNotMatch(source, /^\s*contract\s*\{/m);
    cases.push({ app, code: digest(source).slice(0, 8), source, base, id: app + "/" + id, group, expected });
  }
  for (const [group, min] of [["control", 3], ["change", 1], ["fault", 5]]) {
    assert.ok(variants.filter(v => v.group === group).length >= min);
  }
}
for (const key of ["code", "id"]) assert.equal(new Set(cases.map(c => c[key])).size, cases.length);

function run(cwd, ...args) {
  const r = spawnSync(gamma, args, { cwd, encoding: "utf8", timeout: 180000, maxBuffer: 16 << 20 });
  assert.ifError(r.error);
  assert.equal(r.signal, null);
  return r;
}
async function isolate(c, action) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-independent-"));
  try {
    writeFileSync(join(dir, "app.gamma"), c.source);
    return await action(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function replay() {
  const observations = [];
  for (const c of cases) {
    const { replay } = await import("./" + c.app + "/oracle.mjs");
    const samples = await isolate(c, async dir => {
      const checked = run(dir, "check", "app.gamma");
      assert.equal(checked.status, 0, checked.stderr);
      const build = run(dir, "build", "app.gamma", "app.ts", "--runtime-import", import.meta.resolve("@gamma/runtime"));
      assert.equal(build.status, 0, build.stderr);
      return replay(await import(pathToFileURL(join(dir, "app.ts"))), dir);
    });
    assert.ok(samples.length > 0);
    const names = samples.map(s => s.schedule);
    assert.ok(names.every(s => typeof s === "string" && s.length > 0));
    if (c.expected) assert.ok(samples.some(s => s.issue === c.expected), c.id);
    else assert.ok(samples.every(s => s.issue === null), c.id);
    const earlier = observations.find(s => s.app === c.app);
    if (earlier) assert.deepEqual(names, earlier.samples.map(s => s.schedule));
    observations.push({ app: c.app, code: c.code, samples });
  }
  return { hashes, programs: cases.length, schedules: observations.reduce((n, r) => n + r.samples.length, 0),
    observations: digest(JSON.stringify(observations)) };
}

const output = x => console.log(JSON.stringify(x, null, 2));
if (mode === "freeze") output(await replay());
else {
  const manifest = JSON.parse(read(new URL("./freeze.json", import.meta.url)));
  assert.deepEqual(hashes, manifest.hashes);
  if (mode === "check") {
    assert.deepEqual(await replay(), manifest);
    output(manifest);
  } else if (["single", "pair"].includes(mode)) {
    const dir = join(root, mode);
    mkdirSync(dir);
    const lines = [];
    for (const c of cases.toSorted((a, b) => a.code.localeCompare(b.code))) {
      const r = await isolate(c, async cwd => {
        const pair = mode === "pair";
        if (pair) writeFileSync(join(cwd, "previous.gamma"), c.base);
        const args = pair ? ["previous.gamma", "app.gamma"] : ["app.gamma", "--recover"];
        const call = run(cwd, "review", ...args, "--out", "audit");
        const report = JSON.parse(read(join(cwd, "audit/report.json")));
        return { report, exit: call.status, stderr: call.stderr, text: call.stdout.trimEnd() };
      });
      writeFileSync(join(dir, c.code + ".json"), JSON.stringify(r) + "\n");
      lines.push("### " + c.code + "\n" + r.text);
      console.log(mode, c.code);
    }
    writeFileSync(join(dir, "read.txt"), lines.join("\n\n") + "\n");
  } else if (mode === "score") {
    function result(code, side) {
      const { exit, report: r } = JSON.parse(read(join(root, side, code + ".json")));
      assert.equal(exit, { analyzed: 0, preserved: 0, invalid: 1, changed: 1, incompatible: 1,
        review: 1, failed: 1, unverified: 2 }[r.status]);
      return r;
    }
    const rows = cases.map(({ id, code, group, expected }) => {
      const s = result(code, "single"), p = result(code, "pair");
      return { code, id, group, expected, single: s.status, recovery: s.evidence.recovery?.status ?? null,
        pair: p.status, proof: p.evidence.proof?.status ?? null };
    });
    console.log("[\n  " + rows.map(r => JSON.stringify(r)).join(",\n  ") + "\n]");
  } else throw Error("Use freeze, check, single ROOT, pair ROOT or score ROOT");
}

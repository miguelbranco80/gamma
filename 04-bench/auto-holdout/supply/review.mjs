// Read only sources. Keep expectations and owner schedules out of the review.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [mode, inputs, outputs] = process.argv.slice(2);
assert.ok(["single", "recover", "pair", "results"].includes(mode) && inputs && outputs,
  "node review.mjs single|recover|pair|results INPUTS OUTPUTS");
const root = resolve(process.env.GAMMA_ROOT ?? join(import.meta.dirname, "../../.."));
const bin = join(root, "compiler/bin/gamma");
const { brief } = await import(pathToFileURL(join(root, "compiler/bin/model/brief.mjs")));
const dir = resolve(outputs);
const hash = s => createHash("sha256").update(s).digest("hex");
const read = path => readFileSync(path, "utf8");
const save = (path, data) => writeFileSync(path, data, { flag: "wx" });
const base = read(join(inputs, "base.gamma"));
const sealed = join(inputs, "sealed");
const ids = readdirSync(sealed).filter(s => /^[a-f0-9]{12}$/.test(s)).sort();
assert.equal(ids.length, 27);
const original = hash(base).slice(0, 12);
assert(!ids.includes(original));
ids.push(original);
ids.sort();
const readings = [], scores = [];
const exit = { analyzed: 0, preserved: 0, failed: 1, invalid: 1, incompatible: 1, changed: 1, review: 1, unverified: 2 };
if (mode !== "results") mkdirSync(join(dir, mode));
for (const id of ids) {
  const body = id === original ? base : read(join(sealed, id, "app.gamma"));
  assert.equal(hash(body).slice(0, 12), id);
  const modes = body === base ? ["single", "recover"] : ["single", "recover", "pair"];
  const row = { id, digest: hash(body) };
  for (const phase of modes) {
    if (mode !== "results" && mode !== phase) continue;
    const path = join(dir, phase, id);
    const names = phase === "pair" ? ["previous.gamma", "app.gamma"] : ["app.gamma"];
    if (mode === "results") {
      assert.equal(read(join(path, "app.gamma")), body);
      if (phase === "pair") assert.equal(read(join(path, "previous.gamma")), base);
      const r = JSON.parse(read(join(path, "proof/report.json")));
      assert.deepEqual(r.files, names);
      row[phase] = r.status;
      continue;
    }
    mkdirSync(path);
    if (phase === "pair") save(join(path, "previous.gamma"), base);
    save(join(path, "app.gamma"), body);
    const args = ["review", ...names, ...(phase === "recover" ? ["--recover"] : []), "--out", "proof"];
    const out = spawnSync(bin, args, { cwd: path, encoding: "utf8", timeout: 300000, maxBuffer: 32 << 20 });
    assert.ifError(out.error);
    assert.equal(out.signal, null, out.stderr);
    const report = JSON.parse(read(join(path, "proof/report.json")));
    assert.deepEqual(report.files, names);
    assert.equal(exit[report.status], out.status, out.stderr);
    save(join(path, "review.txt"), out.stdout);
    const code = hash("supply|" + hash(body)).slice(0, 7);
    readings.push({ code, id, full: out.stdout.trimEnd(), short: brief(report) });
    console.log(id, report.status);
  }
  scores.push(row);
}
if (mode === "results") console.log(JSON.stringify(scores, null, 2));
else {
  readings.sort((a,b) => a.code.localeCompare(b.code, "en"));
  assert.equal(new Set(readings.map(x => x.code)).size, readings.length);
  save(join(dir, mode + ".json"), JSON.stringify(readings.map(({ code, id }) => ({ code, id })), null, 2) + "\n");
  for (const style of ["full", "short"]) {
    const text = readings.map(x => "== " + x.code + " ==\n" + x[style]).join("\n\n") + "\n";
    save(join(dir, mode + "-" + style + ".txt"), text);
    console.log(style, hash(text), readings.length);
  }
}

// Capture CLI results with no answer key. Recheck each rendered transcript
// against its original report using the compiler revision that made it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";

const here = import.meta.dirname;
const file = name => readFileSync(name, "utf8");
const json = name => JSON.parse(file(name));
const write = (name, text) => writeFileSync(name, text, { flag: "wx" });
const save = (name, value) => write(name, JSON.stringify(value, null, 2) + "\n");
const hash = value => createHash("sha256").update(value).digest("hex");
export const modes = ["single", "pair", "recover"];
const bin = resolve(process.env.GAMMA_ROOT ?? join(here, "../.."), "compiler/bin");
export const exits = { analyzed: 0, preserved: 0, invalid: 1, changed: 1, incompatible: 1,
  review: 1, failed: 1, unverified: 2 };

function stdout(printReview, r) {
  const log = console.log;
  let text = "";
  try {
    console.log = (...args) => { text += format(...args) + "\n"; };
    printReview(r, "audit");
  } finally { console.log = log; }
  return text;
}

// When reading an existing capture, check the transcript against the
// report, the input against the frozen recipe and each invocation's exit.
export async function capture(sources, root, collect) {
  const names = Object.keys(sources).sort();
  const candidates = names.filter(id => id !== "original");
  assert.ok(names.includes("original") && names.every(id => /^[a-zA-Z0-9_-]+$/.test(id)));
  const load = name => import(pathToFileURL(join(bin, "model", name + ".mjs")));
  const { brief } = await load("brief");
  const { decisions, decisionLines } = await load("decisions");
  const { printReview } = await load("review-text");
  const results = {};
  if (collect) mkdirSync(root);
  for (const mode of modes) {
    const pair = mode === "pair", single = mode === "single";
    const rows = results[mode] = [];
    if (collect) mkdirSync(join(root, mode));
    for (const id of pair ? candidates : names) {
      const cwd = join(root, mode, id);
      const path = name => join(cwd, name);
      const check = (name, text) => {
        if (collect) write(path(name), text);
        else assert.equal(file(path(name)), text, path(name));
      };
      const files = pair ? ["before.gamma", "app.gamma"] : ["app.gamma"];
      const args = ["review", ...files, ...mode === "recover" ? ["--recover"] : [], "--out", "audit"];
      if (collect) mkdirSync(cwd);
      if (pair) check("before.gamma", sources.original);
      check("app.gamma", sources[id]);
      let child;
      if (collect) {
        child = spawnSync(join(bin, "gamma"), args, {
          cwd, timeout: 300000, encoding: "utf8", maxBuffer: 48 << 20
        });
        assert.ifError(child.error);
        assert.equal(child.signal, null);
        write(path("full.txt"), child.stdout);
        write(path("stderr.txt"), child.stderr);
      }
      const raw = file(path("audit/report.json"));
      const r = JSON.parse(raw), e = r.evidence;
      assert.deepEqual(r.files, files);
      assert.ok(Object.hasOwn(exits, r.status));
      assert.equal(file(path("full.txt")), stdout(printReview, r), path("full.txt"));
      const text = brief(r);
      check("brief.txt", text + "\n");
      if (single) check("decisions.txt", decisions(r) + "\n");
      const row = { id, args, exit: exits[r.status], status: r.status, hash: hash(raw),
        replayed: e.search?.change?.replayed, change: e.sourceReplay?.status, proof: e.proof?.status,
        recover: e.recovery?.status, brief: text.split("\n").length,
        view: single ? decisionLines(r).length : undefined };
      if (collect) {
        assert.equal(child.status, row.exit);
        save(path("run.json"), row);
        console.log(mode, id, row.status);
      } else assert.deepEqual(json(path("run.json")), JSON.parse(JSON.stringify(row)));
      rows.push(row);
    }
    if (collect) save(join(root, mode, "score.json"), rows);
    else assert.deepEqual(json(join(root, mode, "score.json")), JSON.parse(JSON.stringify(rows)));
  }
  return results;
}

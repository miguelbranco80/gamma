// The review pass gets only exported source files. Release the key to
// the scorer after saving the results and the hashes of the transcripts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture, exits, modes } from "../automatic/review-capture.mjs";

const hash = x => createHash("sha256").update(x).digest("hex");
const read = file => readFileSync(file, "utf8");
const here = import.meta.dirname;
const original = "77921a820dfae27fe5a44f7d7b99ee5f0cdf4dda6d5bdab7de7bce393520822f";
const key = "f648cc337ae3fd89cb47b3b023bc9073a7893f49f2b2e5dfdf8ffde432a4e52f";

async function review(inputs, root, collect, revision) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  const names = readdirSync(inputs).filter(n => n.endsWith(".gamma")).sort();
  const sources = Object.fromEntries(names.map(n => [n.slice(0, -6), read(join(inputs, n))]));
  assert.equal(names.length, 16);
  assert.equal(hash(sources.original), original);
  const rows = await capture(sources, root, collect);
  const observations = {};
  for (const [id, source] of Object.entries(sources)) {
    const byMode = observations[id] = { input: hash(source) };
    for (const mode of modes) {
      if (mode === "pair" && id === "original") continue;
      const digest = name => hash(read(join(root, mode, id, name + ".txt")));
      byMode[mode] = {
        ...rows[mode].find(r => r.id === id), stdout: digest("full"), summary: digest("brief"),
        ...mode === "single" && { decisions: digest("decisions") },
      };
    }
  }
  return JSON.stringify({ revision, key, observations }, null, 2) + "\n";
}

function score(raw) {
  const { revision, key: commitment, observations } = JSON.parse(raw);
  const data = read(join(here, "sealed/answers.json"));
  assert.equal(commitment, key);
  assert.equal(hash(data), key);
  const { candidates } = JSON.parse(data);
  assert.deepEqual(Object.keys(observations).sort(), ["original", ...Object.keys(candidates)].sort());
  const counts = {};
  for (const [id, byMode] of Object.entries(observations)) {
    const edit = candidates[id];
    assert.equal(byMode.input, edit ? edit.sha256 : original);
    for (const mode of modes) {
      if (mode === "pair" && !edit) {
        assert.ok(!byMode[mode]);
        continue;
      }
      const r = byMode[mode];
      assert.equal(r.id, id);
      assert.ok(Object.hasOwn(exits, r.status));
      assert.equal(r.exit, exits[r.status]);
      for (const h of [r.hash, r.stdout, r.summary, ...mode === "single" ? [r.decisions] : []])
        assert.match(h, /^[a-f0-9]{64}$/);
      const category = mode === "pair" ? edit.intent : mode;
      const label = [category, r.status, r.replayed && "replayed", r.recover].filter(Boolean).join(" ");
      counts[label] = (counts[label] ?? 0) + 1;
    }
  }
  console.log(revision, counts);
}

const [, , action, file, inputs, root, revision] = process.argv;
if (action === "collect") {
  const text = await review(inputs, root, true, revision);
  writeFileSync(file, text, { flag: "wx" });
  console.log(hash(text));
} else {
  const raw = read(file);
  if (action === "compare")
    assert.equal(hash(await review(inputs, root, false, JSON.parse(raw).revision)), hash(raw));
  else assert.equal(action, "score");
  if (file.endsWith("reports-7f79334.json")) assert.equal(hash(raw),
    "64c7332ee4a8be22a22395adc2cea7f0a5feacca396cbf6f276a31ec2a5528ce");
  if (file.endsWith("reports-ef08665.json")) assert.equal(hash(raw),
    "d0624caf39c07db95d3fa9985600ee2d461b556f9133868006bfa784bdfe8467");
  score(raw);
}

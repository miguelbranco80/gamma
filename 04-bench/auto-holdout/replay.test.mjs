import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";
import { corpusHash, digest, subjects } from "./subjects.mjs";

const read = file => JSON.parse(readFileSync(join(import.meta.dirname, file)));
test("the original cases still have the same 134 externally observed outcomes", () => {
  const current = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning",
    join(import.meta.dirname, "run.mjs"), "freeze"], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(current), read("freeze.json"));
});

test("the historical evaluation contains every case and keeps reader opinions separate", () => {
  const first = read("first.json"), readers = read("readers.json");
  assert.equal(first.corpusSHA256, corpusHash);
  assert.deepEqual(first.rows.map(x => x.id), subjects.map(x => x.id));
  const codes = subjects.map(x => digest(corpusHash + "|" + x.id).slice(0, 6));
  assert.deepEqual(first.rows.map(x => x.code), codes);
  assert.deepEqual(readers.map(x => x.code), codes);
  for (const [k, count, falseAlarms] of [["single", 4, 0], ["pair", 14, 1], ["json", 20, 0]]) {
    const diagnoses = readers.flatMap((x, i) => x[k].judgement === "diagnosis" ? [subjects[i]] : []);
    assert.equal(diagnoses.length, count);
    assert.equal(diagnoses.filter(s => s.expected === null).length, falseAlarms);
  }
});

test("the second reading retains every original case, including honest changes and unknowns", () => {
  const first = read("first.json"), next = read("second.json"), readers = read("readers-second.json");
  const identity = ({ code, id, group, expected }) => ({ code, id, group, expected });
  assert.equal(next.corpusSHA256, corpusHash);
  assert.deepEqual(next.rows.map(identity), first.rows.map(identity));
  assert.deepEqual(readers.map(r => r.code), next.rows.map(r => r.code));
  for (const k of ["single", "pair"]) {
    assert.equal(readers.filter(r => r[k].judgement === "diagnosis").length, 18);
    for (const [i, r] of readers.entries()) {
      assert.ok(["diagnosis", "risk", "neutral", "unknown"].includes(r[k].judgement));
      if (r[k].judgement === "diagnosis") assert.notEqual(next.rows[i].expected, null);
    }
  }
  const stopped = next.rows.filter(r => !r.expected && r.pair[1]);
  assert.deepEqual(stopped.map(r => r.id), ["checklist/reverse-order", "appointment/new-window", "lending/wording"]);
  assert.deepEqual(next.rows.filter(r => r.single[1] === 2).map(r => r.id), ["returns/parallel"]);
  for (const r of next.rows) {
    if (r.expected) assert.equal(r.pair[1], 1, r.id);
    if (r.group === "stuck") assert.equal(r.single[0], "failed");
    if (r.single[0] === "failed") assert.equal(r.group, "stuck");
  }
});

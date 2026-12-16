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

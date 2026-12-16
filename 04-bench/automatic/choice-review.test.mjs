// The public report must preserve the condition and the final tie.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { fixture,gamma,prove,radioProgram } from "./choice-cases.mjs";

const desk = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
for (const [source,expected] of [
  [desk,"Select · If pier and hill would each win alone, Press.book.quote takes lower cents, then earlier ready, then pier."],
  [radioProgram(),"Mix · If short_wave and fm would each win alone, Played takes higher peak_db, then lower lag, then fm."]
]) test("the short report includes the whole rule for "+expected.split(" ·")[0],t=>{
  const {dir,file} = fixture(t,source);
  const result = spawnSync(gamma,["review",file,"--out","report","--brief"],
    {cwd:dir,encoding:"utf8",timeout:120000});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.ok(result.stdout.trim().split("\n").some(s=>s.trim()===expected),result.stdout);
  assert.ok(result.stdout.trim().split("\n").every(s=>s.length<=128));
  const {evidence} = JSON.parse(readFileSync(join(dir,"report/report.json")));
  assert.equal(evidence.choices.digest,evidence.currentInduction.digest);
  prove(evidence.choices,join(dir,"report/current"),["sat","sat","sat","sat","sat","unsat"]);
});

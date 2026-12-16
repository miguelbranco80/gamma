// Pairwise obligations are independent of the 35 concrete examples.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { checkRefactors } from "../check-refactors.mjs";

assert.equal(process.argv.length,3,"node refine.mjs RELEASE_DIRECTORY");
const root = resolve(process.argv[2]);
const file = name=>join(root,"blind",name+".gamma");
const hash = path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const key = join(root,"answers.json");
assert.equal(hash(key),"a8def0fb18cffad8a60fd3a48e5da8739ac5ed77702de6753b0c68ce5bafc399");
const {original,candidates} = JSON.parse(readFileSync(key,"utf8"));
assert.equal(hash(file("original")),original);
const pairs = candidates.map(({sha256:digest,intent})=>{
  assert.equal(hash(file(digest)),digest);
  return {before:file("original"),after:file(digest),id:digest.slice(0,8),digest,equivalent:intent==="refactor"};
});
const gamma = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const result = checkRefactors(gamma,join(root,"refine"),pairs);
assert.equal(result.proofs,12);
assert.ok(result.checks>=10);
assert.equal(result.other,32);

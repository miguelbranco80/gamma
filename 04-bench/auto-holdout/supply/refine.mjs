import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkRefactors } from "../check-refactors.mjs";
import { base, candidates, checkFreeze } from "./produce.mjs";

assert.equal(process.argv.length,3,"node refine.mjs NEW_DIRECTORY");
checkFreeze();
const gamma = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const root = resolve(process.argv[2]);
const inputs = join(root,"sealed");
mkdirSync(root);
mkdirSync(inputs);
const file = c=>join(inputs,c.id+".gamma");
for (const c of candidates) writeFileSync(file(c),c.source);
const pairs = candidates.filter(c=>c!==base).map(c=>({
  before:file(base),after:file(c),id:c.id,digest:c.sha256,equivalent:c.kind==="refactor",
}));
const result = checkRefactors(gamma,join(root,"refine"),pairs);
assert.equal(result.proofs,10);
assert.ok(result.checks>=4);
assert.equal(result.other,44);

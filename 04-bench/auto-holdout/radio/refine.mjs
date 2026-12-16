import assert from "node:assert/strict";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { checkRefactors } from "../check-refactors.mjs";
import { cases,gamma,here } from "./prepare.mjs";

assert.equal(process.argv.length,3,"node refine.mjs NEW_DIRECTORY");
const root = resolve(process.argv[2]);
const inputs = join(root,"sealed");
mkdirSync(root);
mkdirSync(inputs);
const frozen = JSON.parse(readFileSync(join(here,"first.json")));
assert.deepEqual(cases.map(c=>c.id).sort(),frozen.map(c=>c.hash));
for (const c of cases) writeFileSync(join(inputs,c.id+".gamma"),c.source);
const [base,...edits] = cases;
assert.equal(base.id,frozen.find(c=>!c.pair).hash);
const pairs = edits.map(e=>({
  before:join(inputs,base.id+".gamma"),after:join(inputs,e.id+".gamma"),
  id:e.id.slice(0,8),digest:e.id,equivalent:e.kind==="refactor",
}));
const result = checkRefactors(gamma,join(root,"refine"),pairs);
assert.equal(result.proofs,10);
assert.equal(result.other,22);
assert.ok(result.checks>=6);

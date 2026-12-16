import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { checkRefactors } from "../check-refactors.mjs";

const gamma = resolve(process.env.GAMMA ?? "compiler/bin/gamma");
assert.equal(process.argv.length,3,"node refine.mjs PREPARED_DIRECTORY");
const root = resolve(process.argv[2]);
const hash = text=>createHash("sha256").update(text).digest("hex");
const rows = JSON.parse(readFileSync(join(root,"inputs.json")));
const frozen = JSON.parse(readFileSync(new URL("./first.json",import.meta.url)));
assert.deepEqual(rows,frozen.map(({single,pair,...row})=>row));
function source(r) {
  const file = join(root,r.app,r.id+".gamma");
  assert.equal(hash(readFileSync(file)),r.digest);
  return file;
}
const pairs = rows.filter(r=>r.id!=="base").map(r=>{
  const base = rows.find(b=>b.id==="base" && b.app===r.app);
  return {before:source(base),after:source(r),id:r.id,digest:r.digest,equivalent:r.kind==="equivalent"};
});
const result = checkRefactors(gamma,join(root,"refine"),pairs);
assert.equal(result.proofs,16);
assert.equal(result.other,44);
assert.ok(result.checks>=8);

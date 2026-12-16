// Run both comparisons for every independently exercised program. The
// compiler receives files only. Replay all positive scalar obligations.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync,readFileSync } from "node:fs";
import { join,resolve } from "node:path";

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
const results = join(root,"refine");
mkdirSync(results);
let proofs = 0, checks = 0, other = 0;
for (const r of rows.filter(r=>r.id!=="base")) {
  const base = rows.find(b=>b.id==="base" && b.app===r.app);
  const files = [source(base),source(r)];
  for (const where of ["forward","reverse"]) {
    if (where==="reverse") files.reverse();
    const out = join(results,r.digest+"-"+where);
    const x = spawnSync(gamma,["refine",...files,"--out",out,"--json"],{encoding:"utf8",timeout:60000});
    assert.ifError(x.error);
    assert.equal(x.signal,null,x.stderr);
    const report = JSON.parse(x.stdout);
    assert.equal(x.status,{proved:0,changed:1,unverified:2}[report.status]);
    console.log(r.id,where,report.status,report.obligations.length);
    if (r.kind!=="equivalent") {
      assert.notEqual(report.status,"proved",r.id);
      other++;
      continue;
    }
    assert.equal(report.status,"proved",r.id+" "+report.error);
    assert.equal(report.enforcement,"included");
    assert.ok(report.proven.includes("freshDecisionEquivalence"));
    proofs++;
    for (const o of report.obligations) {
      const file = join(out,o.file);
      assert.equal(hash(readFileSync(file)),o.digest);
      assert.equal(o.status,"proved");
      const replay = spawnSync("z3",[file],{encoding:"utf8",timeout:15000});
      assert.ifError(replay.error);
      assert.equal(replay.status,0,replay.stderr);
      assert.deepEqual(replay.stdout.trim().split(/\s+/),["sat","unsat"]);
      checks++;
    }
  }
}
assert.equal(proofs,16);
assert.equal(other,44);
console.log({proofs,checks,other});

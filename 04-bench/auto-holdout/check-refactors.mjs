// Run both comparisons for every independently exercised program. The
// compiler receives files only. Replay all positive scalar obligations.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync,readFileSync } from "node:fs";
import { join } from "node:path";

const hash = text=>createHash("sha256").update(text).digest("hex");

export function checkRefactors(binary,results,pairs) {
  mkdirSync(results);
  let proofs = 0, checks = 0, other = 0;
  for (const {before,after,id,digest,equivalent} of pairs) {
    const files = [before,after];
    for (const where of ["forward","reverse"]) {
      if (where==="reverse") files.reverse();
      const out = join(results,digest+"-"+where);
      const x = spawnSync(binary,["refine",...files,"--out",out,"--json"],{encoding:"utf8",timeout:60000});
      assert.ifError(x.error);
      assert.equal(x.signal,null,x.stderr);
      const report = JSON.parse(x.stdout);
      assert.equal(x.status,{proved:0,changed:1,unverified:2}[report.status]);
      console.log(id,where,report.status,report.obligations.length);
      if (!equivalent) {
        assert.notEqual(report.status,"proved",id);
        other++;
        continue;
      }
      assert.equal(report.status,"proved",id+" "+report.error);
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
  console.log({proofs,checks,other});
  return {proofs,checks,other};
}

// A pinned independent key fixes the intents and the exact inputs to score.
// Only the two source files are supplied to each compiler process.
export function checkRelease(binary,root,expectedKey) {
  const file = id=>join(root,"blind",id+".gamma");
  const key = readFileSync(join(root,"answers.json"));
  assert.equal(hash(key),expectedKey);
  const {original,candidates} = JSON.parse(key);
  assert.equal(hash(readFileSync(file("original"))),original);
  const pairs = candidates.map(({sha256:digest,intent})=>{
    assert.equal(hash(readFileSync(file(digest))),digest);
    return {before:file("original"),after:file(digest),id:digest.slice(0,8),digest,equivalent:intent==="refactor"};
  });
  return checkRefactors(binary,join(root,"refine"),pairs);
}

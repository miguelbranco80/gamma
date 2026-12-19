// Check the worker model and make sure the argument depends on the
// transition rules. The runtime tests exercise those rules separately.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const local = resolve(import.meta.dirname,"../../../tools/lean-4.22.0/bin/lean");
const binary = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const dir = mkdtempSync(join(tmpdir(),"gamma-claims-"));
function check(args, status=0) {
  const result = spawnSync(binary.includes("/") ? resolve(binary) : binary,args,
    { cwd:dir, encoding:"utf8", timeout:60000 });
  assert.ifError(result.error);
  const log = result.stdout+result.stderr;
  assert.equal(result.status,status,log);
  return log.trim();
}

try {
  assert.equal(check(["--short-version"]),"4.22.0");
  const code = readFileSync(join(import.meta.dirname,"../../../compiler/bin/core/Claims.lean"),"utf8");
  assert.doesNotMatch(code,/\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  writeFileSync(join(dir,"Claims.lean"),code);
  const names = ["retirements","handoffs","direct","triggered","noCall","repeatRead"];
  const log = check(["-DwarningAsError=true","Claims.lean"]);
  assert.deepEqual(log.split(/\r?\n/),names.map(n=>"'Worker."+n+"' does not depend on any axioms"));
  console.log(log);

  // Require failure in the conservation proof, before the example traces.
  for (const [from,to,claim] of [
    ["(d+1) (u+1) a c","(d+1) (u+2) a c","handoffs"],
    ["(can : readOnly = true)","(can : True)","handoffs"],
    ["d u (a+1) c","(d+1) u (a+1) c","retirements"],
    ["p d u a (c+1)","p d (u+1) a (c+1)","handoffs"]
  ]) {
    assert.equal(code.split(from).length,2,from);
    const edited = code.replace(from,to);
    writeFileSync(join(dir,"Change.lean"),edited);
    const errors = check(["Change.lean"],1);
    const first = Number(errors.match(/Change\.lean:(\d+):\d+: error/)?.[1]);
    const line = name => edited.slice(0,edited.indexOf("theorem "+name)).split("\n").length;
    assert.ok(first >= line(claim) && first < line(claim==="handoffs" ? "direct" : "handoffs"),errors);
    assert.doesNotMatch(errors,/unknown module|unexpected token|unknown identifier/i);
    console.log("Rejected",from,"→",to);
  }
} finally { rmSync(dir,{recursive:true,force:true}); }

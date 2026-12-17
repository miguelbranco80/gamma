// Audit the worker decisions and the separate argument about blind retries.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const local = resolve(import.meta.dirname,"../../../tools/lean-4.22.0/bin/lean");
const binary = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const code = readFileSync(join(import.meta.dirname,"Restart.lean"),"utf8");
const names = ["starts","pending","abandoned","mirror","noBlindGuarantee"];
const dir = mkdtempSync(join(tmpdir(),"gamma-restart-"));
function check(args,status=0) {
  const result = spawnSync(binary.includes("/") ? resolve(binary) : binary,args,
    {cwd:dir,encoding:"utf8",timeout:60_000});
  assert.ifError(result.error);
  const log = (result.stdout+result.stderr).trim();
  assert.equal(result.status,status,log);
  return log;
}

try {
  assert.equal(check(["--short-version"]),"4.22.0");
  assert.doesNotMatch(code,/\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  writeFileSync(join(dir,"Restart.lean"),code);
  const log = check(["-DwarningAsError=true","Restart.lean"]);
  assert.deepEqual(log.split(/\r?\n/),names.map(n=>"'Restart."+n+"' does not depend on any axioms"));
  console.log(log);

  // The last mutation gives the recipient perfect duplicate suppression.
  for (const [from,to,theorem] of [
    ["none => .call body timeout","none => if timeout ≤ now then .expired else .call body timeout","starts"],
    ["if current then","if true then","starts"],
    ["if due ≤ now then .expired","if due < now then .expired","starts"],
    ["otherBoot || decide","otherBoot && decide","abandoned"],
    ["Prefix step send s n u (k+1)","Prefix step send s n u 1","mirror"],
  ]) {
    assert.equal(code.split(from).length,2,from);
    const edited = code.replace(from,to);
    writeFileSync(join(dir,"Change.lean"),edited);
    const errors = check(["Change.lean"],1);
    const first = Number(errors.match(/Change\.lean:(\d+):\d+: error/)?.[1]);
    const line = name => edited.slice(0,edited.indexOf("theorem "+name)).split("\n").length;
    assert.ok(first >= line(theorem) && first < line(names[names.indexOf(theorem)+1]),errors);
    assert.doesNotMatch(errors,/unknown module|unexpected token|unknown identifier/i);
    console.log("Rejected",from,"→",to);
  }
} finally { rmSync(dir,{recursive:true,force:true}); }

// Compile both modules from their sources in a new directory. Check the
// actual dependency reports, including the counterexamples.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const local = resolve(import.meta.dirname,"../../../tools/lean-4.22.0/bin/lean");
const configured = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const binary = configured.includes("/") ? resolve(configured) : configured;
const dir = mkdtempSync(join(tmpdir(),"gamma-ordered-"));
function lean(args,pass=true) {
  const r = spawnSync(binary,args,{cwd:dir,env:{...process.env,LEAN_PATH:dir},
    encoding:"utf8",timeout:60000,maxBuffer:2**20});
  assert.ifError(r.error);
  assert.equal(r.status,pass ? 0 : 1,r.stdout+r.stderr);
  return (r.stdout+r.stderr).trim();
}
function check(name,expected,output=[]) {
  const file = name+".lean", code = readFileSync(join(import.meta.dirname,file),"utf8");
  assert.doesNotMatch(code,/\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  writeFileSync(join(dir,file),code);
  const log = lean(["-DwarningAsError=true",...output,file]);
  assert.deepEqual(log.split(/\r?\n/),expected.map(id=>"'OrderedAttempts."+id+"' does not depend on any axioms"));
  console.log(log);
  return code;
}
try {
  assert.equal(lean(["--short-version"]),"4.22.0");
  const proof = check("OrderedAttempts",["watch","Run.never_reissued","Run.gone","Run.single_iff_fair",
    "Run.fair_iff_head","Run.fair_iff_every","Run.retained_iff","Run.fair_iff_no_retention","Run.lasso_split"],
    ["-o","OrderedAttempts.olean"]);
  check("Controls",["Run.any_iff_every","Controls.any_reply_too_weak",
    "Controls.head_only_too_strong","Controls.stuttering"]);

  for (const [from,to] of [
    [".stay k _ _ => k = 0",".stay _ _ _ => True"],
    [".enter .. => True",".enter k _ _ => k = 0"],
    ["q.eraseIdx i ++ adds","adds ++ q.eraseIdx i"]
  ]) {
    assert.equal(proof.split(from).length,2,from);
    writeFileSync(join(dir,"Edit.lean"),proof.replace(from,to));
    const failure = lean(["Edit.lean"],false);
    assert.match(failure,/Edit\.lean:\d+:\d+: error/);
    assert.doesNotMatch(failure,/unknown module|unexpected token|unknown identifier/i);
    console.log("Lean rejected",to);
  }
} finally { rmSync(dir,{recursive:true,force:true}); }

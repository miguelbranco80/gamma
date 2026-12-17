import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";

const local=resolve(import.meta.dirname,"../../tools/lean-4.22.0/bin/lean");
const binary=process.env.LEAN??(existsSync(local)?local:"lean");
const code=readFileSync(join(import.meta.dirname,"FinalReads.lean"),"utf8");
const names=["stable","afterCommit","afterLabel"];

test("Lean checks the unbounded terminal rules and rejects changed decision and reopening behavior",t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-final-lean-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  function run(args,status=0) {
    const result=spawnSync(binary.includes("/")?resolve(binary):binary,args,
      {cwd:dir,encoding:"utf8",timeout:60000});
    assert.ifError(result.error);
    const log=(result.stdout+result.stderr).trim();
    assert.equal(result.status,status,log);
    return log;
  }
  assert.equal(run(["--short-version"]),"4.22.0");
  assert.doesNotMatch(code,/\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  writeFileSync(join(dir,"FinalReads.lean"),code);
  const log=run(["-j1","-DwarningAsError=true","FinalReads.lean"]);
  assert.deepEqual(log.split(/\r?\n/),names.map(n=>"'FinalReads."+n+"' does not depend on any axioms"));

  for (const [from,to,where] of [
    ["if db.row.terminal then db","if false then db","stable"],
    [".reopen => db",".reopen => {db with row.revision := db.row.revision + 1}","stable"],
    ["if e.entered then e.queued","if false then e.queued","afterCommit"],
    ["if e.entered then e.armed","if false then e.armed","afterCommit"],
    ["label (read e.next) ∈ final","label (read e.next) ∈ live","afterLabel"],
  ]) {
    assert.equal(code.split(from).length,2,from);
    const changed=code.replace(from,to);
    writeFileSync(join(dir,"Changed.lean"),changed);
    const errors=run(["-j1","Changed.lean"],1);
    assert.doesNotMatch(errors,/unknown identifier|unexpected token|unknown module/i);
    const line=Number(errors.match(/Changed\.lean:(\d+):\d+: error/)?.[1]);
    const theorem=changed.split("\n").slice(0,line).findLast(l=>l.startsWith("theorem "));
    assert.equal(theorem?.split(" ")[1],where,errors);
  }
});

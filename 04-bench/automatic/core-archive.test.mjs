import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { appendFileSync,readFileSync,writeFileSync } from "node:fs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { structural } from "../../compiler/bin/core/analysis.mjs";
import { checkInputs,profile } from "../../compiler/bin/core/identity.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { counts,rack,sound } from "./core-cases.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

function imported(t) {
  const {file,dir} = fixture(t,rack(counts[0],...sound[0]).replace("version 1",'version 1\nuse "./middle.gamma"'));
  const middle = join(dir,"middle.gamma"), leaf = join(dir,"leaf.gamma");
  writeFileSync(middle,'module Middle\nversion 1\nuse "./leaf.gamma"\nfn idle() -> Int { 99 }\n');
  writeFileSync(leaf,'module Leaf\nversion 1\nfn six() -> Int { 6 }\n// marker-for-source-digest\n');
  return {dir,file,leaf,middle,out:join(dir,"proof"),required:["calculations"]};
}

test("the archive binds all parsed inputs and the ordinary portable executable separately",async t=>{
  const {dir,file,middle,leaf,out,required} = imported(t);
  const r = await review(gamma,file,{out,required});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  assert.equal(r.completed,true);
  const [u] = r.subjects;
  assert.deepEqual(u.input.modules.map(x=>x.name),["Rack","Middle","Leaf"]);
  assert.deepEqual(u.input.modules.map(x=>x.digest),[file,middle,leaf].map(f=>hash(readFileSync(f))));
  assert.ok(r.profile.runtime.modules.some(x=>x.name === "sqlite-store.ts"));
  assert.deepEqual(r.profile.requested,required);
  const plain = join(dir,"ordinary.ts");
  execFileSync(gamma,["build",file,plain]);
  const bytes = readFileSync(join(out,u.artifact.file));
  assert.deepEqual(bytes,readFileSync(plain));
  assert.equal(hash(bytes),u.compiled);
  assert.equal(u.program,u.compiled);
  const text = readFileSync(join(out,"report.json"),"utf8");
  assert.ok(!text.includes("marker-for-source-digest") && !text.includes(dir));
  const stamp = profile({required});
  const subject = {file,report:u};
  checkInputs(gamma,[subject],{required},stamp);
  const other = structuredClone(stamp);
  other.runtime.modules.pop();
  assert.throws(()=>checkInputs(gamma,[subject],{required},other),/profile changed/);
  appendFileSync(leaf,"// a new explanation\n");
  const after = structural(gamma,file);
  assert.equal(after.report.program,u.program);
  assert.notEqual(after.report.input.plan,u.input.plan);
  assert.throws(()=>checkInputs(gamma,[subject],{required},stamp),/inputs changed/);
});

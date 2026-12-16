// Follow-up after the initial matrix. No pre-registration of these cases.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { spawnSync } from "node:child_process";
const dir = import.meta.dirname;
const compiler=resolve(process.env.GAMMA ?? "compiler/bin/gamma"), out=resolve(process.argv[2]);
const read=name=>readFileSync(join(out,name+".gamma"),"utf8");
function run(name,args) {
  const r=spawnSync(compiler,args,{cwd:out,encoding:"utf8",timeout:120000,maxBuffer:16*1024*1024});
  assert.ifError(r.error);
  writeFileSync(join(out,name+".log"), r.stdout+r.stderr);
  console.log(name,r.status,(r.stdout||r.stderr).split("\n")[0]);
}
const policy=readFileSync(join(dir,"board.policy"),"utf8");
writeFileSync(join(out,"board.policy"),policy);
for(const key of ["tie","safe","label","early","reversed","duplicated","race"]) {
  run(key+"-policy",["verify",key+".gamma","--policy","board.policy","--require","Reach_can_tie","--out",key+"-policy"]);
}
writeFileSync(join(out,"tieclaims.gamma"),read("tie")+"\n"+policy);
run("claims",["review","tieclaims.gamma","--out","claims"]);
for(const [key,test] of [
  ["rareorder", "b - a == 60000"],
  ["hiddenorder", "b - a == 60000 && a + b == 60200"],
]){
 const code=read("safe").replace("First(margin(b, a))","First(if "+test+" { 0 } else { margin(b, a) })");
 assert.notEqual(read("safe"),code);
 const src=key+".gamma";
 writeFileSync(join(out,src),code);
 run(key+"-build",["build",src,key+".ts","--local"]);
 run(key+"-single",["review",src,"--out",key+"-single"]);
 run(key+"-pair",["review","safe.gamma",src,"--out",key+"-pair"]);
}

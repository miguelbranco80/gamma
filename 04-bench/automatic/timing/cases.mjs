import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join,resolve } from "node:path";
import { spawnSync } from "node:child_process";
const dir = import.meta.dirname;
const base = readFileSync(join(dir, "safe.gamma"), "utf8");
const rows = [
  ["same", "a < b", "b > a"],
  ["duplicated", ".right(heat, 2,", ".right(heat, 1,"],
  ["cancelled", "stay Timing { hasLeft: true,", "enter Timing { hasLeft: true,"],
  ["race", "if faster(a, b) { enter First(margin(b, a)) }", "if faster(a, b) { enter Second(margin(b, a)) }"],
  ["reversed", "a < b", "a > b"],
  ["tie", "a < b", "a <= b"],
  ["label", 'result: "Lane 1"', 'result: "Lane 2"'],
  ["rare", "slow - fast", "if slow - fast == 60000 { 0 } else { slow - fast }"],
  ["overflow", "slow - fast", "(slow - fast) * 1000000000 / 1000000000"],
  ["early", "left::TimedOut => enter Manual", "left::TimedOut => enter Second(0)"],
];
const compiler=resolve(process.env.GAMMA ?? "compiler/bin/gamma"), out=resolve(process.argv[2]);
mkdirSync(out);
function run(name,args) {
  const r=spawnSync(compiler,args,{cwd:out,encoding:"utf8",timeout:120000,maxBuffer:16*1024*1024});
  assert.ifError(r.error);
  writeFileSync(join(out,name+".log"), r.stdout+r.stderr);
  return r.status;
}
for (const [key,from,to] of [["safe"], ...rows]) {
  const code = from ? base.replace(from,to) : base;
  if (from) assert.notEqual(base,code,key);
  const src=key+".gamma";
  writeFileSync(join(out,src),code);
  const check=run(key+"-check",["check",src]);
  if (check!==0) { console.log(key,"check failed"); continue; }
  const build=run(key+"-build",["build",src,key+".ts","--local"]);
  const one=run(key+"-single",["review",src,"--out",key+"-single"]);
  const pair=from && run(key+"-pair",["review","safe.gamma",src,"--out",key+"-pair"]);
  console.log(key,{build,one,pair});
}

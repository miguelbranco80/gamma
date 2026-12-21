// The experiments write only to a fresh directory inside the checkout.
import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { mkdirSync,mkdtempSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const root = resolve(import.meta.dirname,"../..");
export const gamma = join(root,"compiler/bin/gamma");
export function trial(name) {
  const base = join(root,"gamma-reports","prototype");
  mkdirSync(base,{recursive:true});
  const dir = mkdtempSync(join(base,name+"-"));
  console.log(dir);
  return dir;
}

export async function build(dir,source) {
  mkdirSync(dir,{recursive:true});
  const file = join(dir,"app.gamma"), out = join(dir,"app.ts");
  writeFileSync(file,source,{flag:"wx"});
  execFileSync(gamma,["check",file]);
  execFileSync(gamma,["build",file,out,"--local"]);
  return import(pathToFileURL(out));
}

export function verify(dir,names,expected="met",recheck=false,options=[]) {
  const args = ["verify","app.gamma","--core","--json",...options,...names.flatMap(s=>["--require",s]),
    recheck?"--recheck":"--out","proof"];
  const r = spawnSync(gamma,args,{cwd:dir,encoding:"utf8",maxBuffer:32<<20,timeout:180000,
    env:{...process.env,TMPDIR:dir}});
  if (r.error) throw r.error;
  assert.equal(r.status,expected==="met"?0:1,r.stderr+" "+r.stdout?.slice(-750));
  const report = JSON.parse(r.stdout);
  assert.equal(report.status,expected);
  assert.ok(report.completed,JSON.stringify(report.failures));
  if (recheck) assert.equal(report.recheck.status,"reproduced");
  return report;
}

export function edit(source,from,to) {
  const parts = source.split(from);
  assert.equal(parts.length,2,"Expected exactly one edit site for "+from);
  assert.notEqual(from,to);
  return parts.join(to);
}

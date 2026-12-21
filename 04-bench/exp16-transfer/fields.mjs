// Secondary test. Change only how three reply comparisons are written.
// Stage and Inputs are flat records with no other fields.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {variants,judge} from "./build/cases.mjs";

function expand(source) {
  function edit(before,after) {
    assert.equal(source.split(before).length,2);
    source = source.replace(before,after);
  }
  for (const name of ["code","assets"]) {
    edit(`result.job != stage(plan, "${name}", p.${name})`,
      `result.job.plan != plan || result.job.track != "${name}" || result.job.index != p.${name}.done || result.job.base != p.${name}.bundle`);
  }
  edit("result.inputs == inputs(plan, s.progress)",
    "result.inputs.plan == plan && result.inputs.code == s.progress.code.bundle && result.inputs.assets == s.progress.assets.bundle");
  return source;
}

const root = resolve(import.meta.dirname,"../..");
const gamma = join(root,"compiler/bin/gamma");
const base = join(root,"gamma-reports/trial16");
mkdirSync(base,{recursive:true});
const out = mkdtempSync(join(base,"fields-"));
console.log(out);
const env = {...process.env,TMPDIR:out};
for (const [id,source] of [
  ["original",variants[0].source],
  ["expanded",expand(variants[0].source)],
  ["expanded-retry",expand(variants.find(v=>v.id==="repeat-assembly").source)]
]) {
  const cwd = join(out,id);
  mkdirSync(join(cwd,"db"),{recursive:true});
  writeFileSync(join(cwd,"app.gamma"),source);
  execFileSync(gamma,["build","app.gamma","app.ts","--local"],{cwd,env});
  const obs = await judge(await import(pathToFileURL(join(cwd,"app.ts"))),join(cwd,"db"));
  assert.equal(obs.ran,10);
  assert.equal(obs.failures.length>0,id==="expanded-retry");
  writeFileSync(join(cwd,"oracle.json"),JSON.stringify(obs));
  const args = ["verify","app.gamma","--core","--temporal","--monotone-time",
    "--policy",join(import.meta.dirname,"build/intent.policy"),
    "--require","peak/Farm.assemble/2","--json"];
  const p = spawnSync(gamma,args,{cwd,env,encoding:"utf8",timeout:120000,maxBuffer:64*1024*1024});
  if (p.error?.code==="ETIMEDOUT") {console.log(id,"timeout");continue;}
  assert.ifError(p.error);
  const r = JSON.parse(p.stdout);
  writeFileSync(join(cwd,"report.json"),p.stdout);
  const u = r.subjects[0], c = u.correspondence;
  const b = u.temporal?.bounds.find(b=>b.operation==="Farm.assemble");
  const q = u.questions.find(q=>q.id==="policy/pack_budget");
  console.log(id,r.status,c?.guards.checked,c?.assignments.open,q?.status,b?.status,b?.limit,b?.observed?.count);
}

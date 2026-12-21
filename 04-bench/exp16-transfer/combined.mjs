// Add the same approved change to each charger. Does the first reported
// difference explain anything beyond the change we asked for?
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {variants,judge} from "./charge/cases.mjs";

const root = resolve(import.meta.dirname,"../..");
const gamma = join(root,"compiler/bin/gamma");
const base = join(root,"gamma-reports/trial16");
mkdirSync(base,{recursive:true});
const out = mkdtempSync(join(base,"combined-"));
console.log(out);
const env = {...process.env,TMPDIR:out};
mkdirSync(join(out,"old"));
writeFileSync(join(out,"old/app.gamma"),variants[0].source);
for (const {id,kind,source} of variants) {
  if (kind==="safe") continue;
  const change = "send Station.stop(session, timeout: 10s)";
  assert.equal(source.split(change).length,5);
  const cwd = join(out,id);
  mkdirSync(join(cwd,"db"),{recursive:true});
  writeFileSync(join(cwd,"app.gamma"),source.replaceAll(change,change.replace("10s","20s")));
  execFileSync(gamma,["build","app.gamma","app.ts","--local"],{cwd,env});
  const obs = await judge(await import(pathToFileURL(join(cwd,"app.ts"))),join(cwd,"db"));
  assert.equal(obs.ran,9);
  assert.equal(obs.failures.length>0,kind==="fault");
  writeFileSync(join(cwd,"oracle.json"),JSON.stringify(obs));
  for (const reference of ["old","original"]) {
    const p = spawnSync(gamma,["review","../"+reference+"/app.gamma","app.gamma","--json"],
      {cwd,env,timeout:120000,encoding:"utf8",maxBuffer:64*1024*1024});
    assert.ifError(p.error);
    const r = JSON.parse(p.stdout);
    writeFileSync(join(cwd,reference+".json"),p.stdout);
    writeFileSync(join(cwd,reference+".txt"),brief(r));
    const change = r.evidence?.search?.change;
    console.log(id,reference,r.status,change?.path,change?.before,change?.after,change?.replayed);
  }
}

const baseline = readFileSync(join(out,"original/old.txt"),"utf8");
for (const {id,kind} of variants) if (kind==="fault") {
  console.log(id,"same brief as timeout alone:",baseline===readFileSync(join(out,id,"old.txt"),"utf8"));
}

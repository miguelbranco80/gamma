// Freeze the inputs and independent expectations before presenting either
// program to the verifier. Each comparison runs in its own empty directory.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const [mode,dir] = process.argv.slice(2);
assert.ok(["prepare","single","pair","score"].includes(mode) && dir,
  "node run.mjs prepare|single|pair|score DIRECTORY");
const root = resolve(dir), bin = resolve(process.env.GAMMA ?? "compiler/bin/gamma");
const apps = ["pickup","subtitle"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const text = file=>readFileSync(join(root,file),"utf8");
const json = file=>JSON.parse(text(file));
const save = (file,data)=>writeFileSync(join(root,file),data,{flag:"wx"});
function check(r) {
  assert.ifError(r.error);
  assert.equal(r.signal,null,r.stderr);
  return r;
}
if (mode==="prepare") {
  mkdirSync(root);
  const rows = [];
  for (const app of apps) {
    for (const action of ["prepare","exercise"]) {
      const r = check(spawnSync(process.execPath,[join(import.meta.dirname,app,action+".mjs"),join(root,app)],
        {env:{...process.env,GAMMA:bin},encoding:"utf8",timeout:240000}));
      assert.equal(r.status,0,r.stdout+r.stderr);
      save(app+"-"+action+".log",r.stdout+r.stderr);
    }
    const cases = json(app+"/cases.json");
    assert.equal(cases.length,16);
    assert.equal(cases.filter(x=>x.id==="base" && x.kind==="baseline").length,1);
    for (const {id,kind} of cases) {
      assert.ok(["baseline","equivalent","intentional","fault"].includes(kind));
      const digest = hash(text(app+"/"+id+".gamma"));
      rows.push({digest,app,id,kind});
    }
  }
  assert.equal(new Set(rows.map(r=>r.digest)).size,rows.length);
  rows.sort((a,b)=>a.digest.localeCompare(b.digest));
  save("inputs.json",JSON.stringify(rows,null,2)+"\n");
  console.log("Prepared",rows.length,"programs");
  process.exit(0);
}
const rows = json("inputs.json");
function source(r) {
  const body = text(r.app+"/"+r.id+".gamma");
  assert.equal(hash(body),r.digest);
  return body;
}
if (mode==="score") {
  const scores = [];
  for (const r of rows) {
    source(r);
    const read = m=>json(m+"/"+r.digest+"/proof/report.json");
    const one = read("single"), pair = r.id==="base" ? undefined : read("pair");
    scores.push({...r,single:one.status,pair:pair?.status});
  }
  console.log(JSON.stringify(scores,null,2));
} else {
  mkdirSync(join(root,mode));
  for (const r of rows) {
    if (mode==="pair" && r.id==="base") continue;
    const base = rows.find(x=>x.app===r.app && x.id==="base");
    const where = mode+"/"+r.digest;
    mkdirSync(join(root,where));
    if (mode==="pair") save(where+"/old.gamma",source(base));
    save(where+"/app.gamma",source(r));
    const args = mode==="pair" ? ["old.gamma","app.gamma"] : ["app.gamma"];
    const result = check(spawnSync(bin,["review",...args,"--out","proof"],{
      cwd:join(root,where),timeout:240000,encoding:"utf8",maxBuffer:16<<20}));
    save(where+"/review.txt",result.stdout);
    save(where+"/errors.txt",result.stderr);
    const {status} = json(where+"/proof/report.json");
    assert.equal(result.status,{analyzed:0,preserved:0,invalid:1,changed:1,incompatible:1,review:1,failed:1,unverified:2}[status]);
    console.log(r.digest.slice(0,10),status);
  }
}

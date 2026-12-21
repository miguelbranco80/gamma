// Secondary test. Does the first failed invariant hide other useful answers?
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {resolve,join} from "node:path";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir = resolve(process.argv[2]);
const lines = readFileSync(join(dir,"intent.policy"),"utf8").trim().split("\n").slice(1,-1);
const out = join(dir,"separate");
mkdirSync(out);
for (const line of lines) {
  const [,kind,key] = line.match(/^\s*(invariant|witness) (\w+):/);
  const name = (kind === "invariant" ? "Inv_" : "Reach_")+key;
  writeFileSync(join(out,key+".policy"),"contract {\n"+line+"\n}\n");
  for (const {id} of JSON.parse(readFileSync(join(dir,"oracle.json")))) {
    const p = spawnSync(gamma,["verify","app.gamma","--policy","../separate/"+key+".policy",
      "--require",name,"--json"],{cwd:join(dir,id),encoding:"utf8",timeout:120000,
      maxBuffer:64*1024*1024,env:{...process.env,TMPDIR:out}});
    assert.ifError(p.error);
    const r = JSON.parse(p.stdout);
    writeFileSync(join(out,id+"."+key+".json"),p.stdout);
    console.log(id,key,r.status,r.claims[0]?.execution?.status ?? r.witnesses[0]?.status ?? "");
  }
}

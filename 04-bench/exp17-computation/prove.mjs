import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {source,edits} from "./cases.mjs";

const here = import.meta.dirname;
const root = resolve(here,"../..");
const out = join(root,"gamma-reports/trial17");
mkdirSync(out,{recursive:true});
const cwd = mkdtempSync(join(out,"proof-"));
console.log("Artifacts",cwd);
const env = {...process.env,TMPDIR:cwd,DOTNET_CLI_HOME:cwd,DOTNET_NOLOGO:"1",
  DOTNET_CLI_TELEMETRY_OPTOUT:"1",DOTNET_BUNDLE_EXTRACT_BASE_DIR:cwd};
function run(bin,args,status=0) {
  const p=spawnSync(bin,args,{cwd,env,timeout:60000,encoding:"utf8"});
  assert.ifError(p.error);
  assert.equal(p.status,status,p.stdout+p.stderr);
  return p.stdout;
}
const project = join(cwd,"project");
run("rustc",["--edition=2021","-A","dead_code",join(here,"project.rs"),"-o",project]);
const contracts=readFileSync(join(here,"contracts.dfy.in"),"utf8");
const loop=readFileSync(join(here,"loop.dfy"),"utf8");

function check(name,src,{spec=contracts,client="",failure,location}={}) {
  writeFileSync(join(cwd,name+".gamma"),src);
  run(join(root,"compiler/bin/gamma"),["check",name+".gamma"]);
  writeFileSync(join(cwd,name+".in"),spec);
  const model=run(project,[name+".gamma",name+".in"])+client;
  const file=name+".dfy";
  writeFileSync(join(cwd,file),model);
  const log=run("dafny",["verify","--cores","3","--verification-time-limit","8",file],failure?4:0);
  writeFileSync(join(cwd,name+".log"),log);
  assert.doesNotMatch(log,/timed out|inconclusive|resource limit|internal error/i);
  if(failure) {
    assert.match(log,/finished with \d+ verified, 1 error\s*$/);
    assert.match(log,failure);
    const lines=[...log.matchAll(/\.dfy\((\d+),\d+\): (?:Related location|Error):/g)]
      .map(m=>model.split("\n")[Number(m[1])-1]);
    assert.ok(lines.some(l=>l.includes(location)),lines.join("\n"));
    console.log(name,log.match(/Error: (.*)/)[1],location);
  } else {
    assert.match(log,/finished with \d+ verified, 0 errors/);
    const audit=run("dafny",["audit",file]);
    assert.match(audit,/completed with 0 findings/);
    console.log(name,log.trim(), "Audit clean.");
  }
}

check("original",source,{client:loop});
const pre=/Error: function precondition could not be proved/;
const post=/Error: a postcondition could not be proved/;
const progress=/Error: decreases (?:clause|expression) might not decrease/;
const failures={
  square:[pre,"lo * lo <= n < hi * hi"],
  duplicate:[pre,"s[i] < k"],
  erase:[post,"ensures multiset(values(r))"],
  refund:[post,"ensures total(r) == total(b)"],
  stuck:[progress,"narrow(n, lo, hi)"],
  overshoot:[pre,"-Max <= x <= Max"]
};
for (const [name,src] of Object.entries(edits)) {
  const [failure,location]=failures[name];
  check(name,src,{failure,location});
}
check("loopStuck",source,{client:loop.replace("lo := checked(mid + 1)","lo := mid"),
  failure:progress,location:"while lo < hi"});

// Deliberately weaker controls, separate from every full proof above.
// Omit the client that depends on length preservation in both paired runs.
check("membershipOnly",edits.erase,{spec:contracts.replace(/^  ensures multiset.*\n/gm,"")});
check("unboundedIntermediate",edits.overshoot,{spec:contracts.replace("requires -Max <= x <= Max","")});

import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {variants,judge} from "../exp16-transfer/stock/cases.mjs";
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
const numbers=readFileSync(join(here,"numbers.dfy"),"utf8");
const contracts=numbers+readFileSync(join(here,"contracts.dfy.in"),"utf8");
const loop=readFileSync(join(here,"loop.dfy"),"utf8");

function check(name,src,{spec=contracts,client="",failure,location,step=false,alsoRange=false}={}) {
  writeFileSync(join(cwd,name+".gamma"),src);
  run(join(root,"compiler/bin/gamma"),["check",name+".gamma"]);
  writeFileSync(join(cwd,name+".in"),spec);
  const model=run(project,[name+".gamma",name+".in",...(step?["--conserve"]:[])])+client;
  const file=name+".dfy";
  writeFileSync(join(cwd,file),model);
  const log=run("dafny",["verify","--cores","3","--verification-time-limit","8",file],failure?4:0);
  writeFileSync(join(cwd,name+".log"),log);
  assert.doesNotMatch(log,/timed out|inconclusive|resource limit|internal error/i);
  if(failure) {
    if(alsoRange) {
      assert.match(log,/finished with \d+ verified, 2 errors\s*$/);
      assert.match(log,pre);
      assert.ok(log.includes("-Max <= x <= Max"));
    } else assert.match(log,/finished with \d+ verified, 1 error\s*$/);
    assert.match(log,failure);
    const lines=[...log.matchAll(/\.dfy\((\d+),\d+\): (?:Related location|Error):/g)]
      .map(m=>model.split("\n")[Number(m[1])-1]);
    assert.ok(lines.some(l=>l.includes(location)),lines.join("\n"));
    console.log(name,[...log.matchAll(/Error: (.*)/g)].map(m=>m[1]).join(", "),location);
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

// The exact same proof template for a second single-state machine.
const grains=readFileSync(join(here,"sand.dfy"),"utf8");
const glass=readFileSync(join(here,"hourglass.gamma"),"utf8");
for (const [name,src,location,expected] of [
  ["sand",glass,null,[[10,0],[6,4],[4,6],[0,10]]],
  ["empty",glass.replace("upper: grains","upper: 0"),"ensures total(r) == grains",[[0,0],[0,0],[0,0],[0,0]]],
  ["spill",glass.replace("glass.lower + moved","glass.lower"),"total(step(b,e))",[[10,0],[6,0],[0,6],[0,6]]],
  ["noFlip",glass.replace("e.invert == 1","e.invert == 0"),null,[[10,0],[6,4],[6,4],[0,10]]]
]) {
  check(name,src,{step:true,spec:numbers,client:grains,location,failure:location?post:null});
  run(join(root,"compiler/bin/gamma"),["build",name+".gamma",name+".ts","--local"]);
  const {createHourglass}=await import(pathToFileURL(join(cwd,name+".ts")));
  const timer=createHourglass({db:":memory:",externals:{}});
  try {
    const trace=[timer.create("A",{grains:10}),timer.flow("A",{grains:4}),
      timer.orient("A",{invert:1}),timer.flow("A",{grains:12})];
    assert.deepEqual(trace.map(e=>e.state.value),expected.map(([upper,lower])=>({upper,lower})));
  } finally {await timer.close();}
}

// Reuse the previous study's exact sources and SQLite oracle. Keep these
// retrospective claims separate from the original blind trial.

const ledger=readFileSync(join(here,"stock.dfy"),"utf8");
const tickets=readFileSync(join(here,"tickets.dfy"),"utf8");
const defects={
  "reject-exact-fit":'Ticket(r.order,r.units,"Held")',
  "forget-short-ticket":'Ticket(r.order,r.units,"Short")',
  "accept-old-cancel":"selected(step(b,Cancel(c)),c.desk)",
  "refund-first-quantity":"total(step(b,e))",
  "replace-fulfilled-total":"total(step(b,e))"
};
const wrongResult=variants[0].source.replace('result: "Busy"','result: "Short"');
assert.notEqual(wrongResult,variants[0].source);
for (const {id,source:src,kind} of [...variants,{id:"wrong-result",source:wrongResult,kind:"fault"}]) {
  const name="warehouse-"+id;
  const location=defects[id];
  const alsoRange=id==="refund-first-quantity";
  for(const [label,client] of [["quantity",ledger],["both",ledger+tickets]]) {
    const fails=location && (label==="both" || location.startsWith("total("));
    check(name+"-"+label,src,{step:true,spec:numbers,client,location,alsoRange,failure:fails?post:null});
  }
  const dir=join(cwd,name);
  mkdirSync(dir);
  run(join(root,"compiler/bin/gamma"),["build",name+"-both.gamma",name+".ts","--local"]);
  const app=await import(pathToFileURL(join(cwd,name+".ts")));
  const {ran,failures}=await judge(app,dir);
  assert.equal(ran,8);
  assert.equal(Boolean(failures.length),kind==="fault",id);
  console.log(name,ran,"SQLite scenarios.",failures[0]??"All passed.");
}

import { spawnSync } from "node:child_process";
import { writeFileSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve,join } from "node:path";
import { strict as assert } from "node:assert";
// The independent predicates change only at the listed boundaries.
// We include representatives on both sides, including safe integer ends.
const M=Number.MAX_SAFE_INTEGER;
const rules=[
 ["self > 0", x=>x>0],["self >= 1",x=>x>=1],["1 <= self", x=>1<=x],["self >= 0",x=>x>=0],
 ["self > -1", x=>x>-1],["self > -2",x=>x>-2],["-1 <= self",x=>-1<=x],
 ["self <= 2", x=>x<=2],["self < 3", x=>x<3],["3 > self",x=>3>x],
 ["self <= 1 && self >= 1", x=>x===1], ["self < 2 && self > 0", x=>x===1],
 ["2 <= self && self <= 1", x=>false],["self < 0 && self > 0", x=>false],
 ["self >= -9007199254740991", x=>x>=-M],["self > -9007199254740991", x=>x>-M],
 ["self >= -9007199254740990", x=>x>=-M+1],
 ["self <= 9007199254740991",x=>x<=M],["self < 9007199254740991",x=>x<M],
 ["self <= 9007199254740990",x=>x<=M-1],
 ["self > 9007199254740991",x=>false],["self < -9007199254740991", x=>false],
];
const xs=[-M,-M+1,-M+2,-3,-2,-1,-0,0,1,2,3,4,M-2,M-1,M];
const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir = mkdtempSync(join(tmpdir(),"gamma-intervals-"));
try {
for (const base of ["Int","Nat"]) {
 const inputs=rules.map(([test,pred],i)=>{
  const file=join(dir,"rule-"+i+".gamma");
  writeFileSync(file,`module Gauge
version 1
type Level = ${base} where ${test}
event { Record(Level) }
states v1 { Waiting terminal Saved }
machine Gauge { init() => enter Waiting state Waiting { on Record => enter Saved } }`);
  return {file,test,set:xs.filter(x=>(base==="Int"||x>=0)&&pred(x))};
 });
 let compatible=0,distinct=0;
 for (const a of inputs) for (const b of inputs){
  const p=spawnSync(gamma,["compat",a.file,b.file,"--json"],{encoding:"utf8",timeout:15000});
  const expected=a===b || !!a.set.length && JSON.stringify(a.set)===JSON.stringify(b.set);
  assert.ifError(p.error);
  assert.equal(p.status,expected?0:1,p.stderr+" "+p.stdout);
  assert.equal(JSON.parse(p.stdout).status,expected?"compatible":"incompatible",a.test+" VS "+b.test+" "+p.stdout);
  if(expected)compatible++;else distinct++;
 }
 assert.deepEqual([compatible,distinct],base==="Int" ? [46,438] : [94,390]);
 console.log(base,{compatible,distinct});
}
} finally {
  rmSync(dir,{recursive:true,force:true});
}

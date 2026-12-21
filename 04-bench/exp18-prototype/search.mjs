import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { build,edit,gamma,trial } from "./run.mjs";

const source = readFileSync(new URL("search.gamma",import.meta.url),"utf8");
const dir = trial("search");
const { lowerBound } = await build(dir,source);
let cases = 0;

function visit(xs) {
  for (let key=0;key<=6;key++) {
    const expected = xs.findIndex(x=>x>=key);
    assert.equal(lowerBound(xs,key),expected===-1?xs.length:expected);
    cases++;
  }
  if (xs.length===8) return;
  for (let n=xs.at(-1) ?? 0;n<=5;n++) visit([...xs,n]);
}
visit([]);
const max = Number.MAX_SAFE_INTEGER;
assert.equal(lowerBound([0,max,max],max),1);
assert.equal(lowerBound(Array.from({length:100000},(_,i)=>i),98989),98989);
assert.throws(()=>lowerBound([4,1],2),/requires/);
assert.throws(()=>lowerBound([4,-1],2));
assert.throws(()=>lowerBound([0],max+1));
console.log(cases,"small searches, two boundary cases, three refusals");

for (const [i,[from,to]] of [
  ["lo = mid + 1","key = mid + 1"],
  ["lo = mid + 1","mid = mid + 1"],
  ["lo = mid + 1","lo = true"],
  ["return lo","return mid"],
  ["decreases hi - lo","decreases lo == hi"],
  ["invariant 0 <= lo","invariant 0 <= missing"],
  ["xs[mid]","xs[true]"],
  ["if xs[mid] < key","if forall i in 0 ..< lo => xs[i] < key"],
  ["var lo = 0","var lo = 0 var lo = 1"],
  ["ensures result <= xs.length","ensures lo <= xs.length"],
  ["requires sorted(xs)","requires sorted(key)"],
].entries()) {
  const file = join(dir,"invalid-"+i+".gamma");
  writeFileSync(file,edit(source,from,to));
  const r = spawnSync(gamma,["check",file],{encoding:"utf8"});
  assert.equal(r.status,1,from);
  assert.match(r.stderr,/error\[E/);
}
const invalid = await build(join(dir,"bad-index"),edit(source,"xs[mid]","xs[hi]"));
assert.throws(()=>invalid.lowerBound([4],3),/invalid list index/);
console.log("11 static refusals and one checked out-of-range access");

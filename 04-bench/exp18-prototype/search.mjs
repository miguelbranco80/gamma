import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { build,edit,gamma,trial,verify } from "./run.mjs";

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

// Pin each family separately. A weaker author claim cannot silently drop
// its subscript or progress checks in a subsequent version.
const names = ["entry","preserve","bounds","arithmetic","division","decreases","result"]
  .map(label=>"loop/lowerBound/"+label);
const report = verify(dir,names);
assert.equal(report.subjects[0].questions.length,names.length);
verify(dir,names,"met",true);
console.log("All seven inductive checks met and reproduced");

for (const [from,to,missing] of [
  ["xs[mid] < key","xs[mid] <= key","preserve"],
  ["lo = mid + 1","lo = mid","decreases"],
  ["xs[mid]","xs[hi]","bounds"],
  ["return lo","return lo + 1","result"],
  ["requires sorted(xs)","","preserve"],
  ["requires sorted(xs)","requires false","entry"],
  ["var hi = xs.length","var hi = xs.length - 1","entry"],
  ["ensures result <= xs.length","ensures xs[result] >= key","bounds"],
  ["(hi - lo) / 2","(hi - lo) / 0","division"],
  ["return lo","return lo + 9007199254740991 - 9007199254740991","arithmetic"],
  ["in 0 ..< result =>","in 0 ..< result + 1 =>","bounds"],
]) {
  const sub = join(dir,"mutation-"+from.replace(/\W/g,"")+"-"+missing);
  await build(sub,edit(source,from,to));
  const {failures} = verify(sub,[],"unverified");
  assert.ok(failures.some(r=>r.id==="loop/lowerBound/"+missing),JSON.stringify({from,to,failures}));
  console.log("Unproved",missing,"for",to || "missing precondition");
}

// A different body exercises signed division, sequential assignments,
// branch scope, multiple functions and guarded access to an empty list.
const count = `module Loops
version 1

fn count(n: Nat) -> Nat
  ensures result == n
{
  var i = 0
  while i < n
    invariant 0 <= i && i <= n
    decreases n - i
  {
    i = i + 1
    let next = i
    i = next
  }
  return i
}

fn first(xs: List<Int>) -> Int
  requires xs.length == 0 || xs[0] >= -5
  ensures result >= -2
  ensures xs.length == 0 || result == xs[0] / 2
{
  var seen = 0
  var value = 0
  while seen < xs.length
    invariant 0 <= seen && seen <= xs.length
    invariant value >= -2
    invariant seen == 0 || value == xs[0] / 2
    decreases xs.length - seen
  {
    if seen == 0 {
      value = xs[seen] / 2
    }
    seen = seen + 1
  }
  return value
}`;
const more = join(dir,"other");
const module = await build(more,count);
assert.equal(module.count(45),45);
assert.equal(module.first([]),0);
assert.equal(module.first([-5,4]),-2);
assert.throws(()=>module.first([-6]),/requires/);
verify(more,[]);
console.log("Checked two other functions including guarded access and signed division");

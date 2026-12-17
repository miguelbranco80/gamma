// Check what each report can transfer from the program to the worker.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { workerCalls } from "../../../compiler/bin/model/worker-calls.mjs";
import { methodOf } from "../../../compiler/bin/model/load.mjs";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const files=process.argv.slice(2);
assert(files.length,"pass at least one program");
const totals={files:files.length,analyzed:0,withWrites:0,methods:0,open:0};
const bounds=new Map(),starts={routes:0,undated:0,cutoff:0,open:0};
for (const file of files) {
  const report=JSON.parse(execFileSync(gamma,["review",file,"--json"],
    {encoding:"utf8",maxBuffer:48<<20,timeout:240000}));
  const {currentInduction,workerCalls:proof}=report.evidence;
  assert.equal(report.status,"analyzed",file);
  totals.analyzed++;
  assert.deepEqual(workerCalls(report),proof);
  const methods=new Set(currentInduction?.requests?.filter(r=>r.kind==="write").map(r=>methodOf(r.operation)));
  if (methods.size) totals.withWrites++;
  const names=currentInduction?.requests?.filter(r=>r.kind==="write").map(r=>r.operation) ?? [];
  starts.routes+=names.length;
  if (proof?.restart) {
    const {undated,cutoff}=proof.restart;
    assert.deepEqual([...undated,...cutoff].sort(),names.toSorted());
    starts.undated+=undated.length;
    starts.cutoff+=cutoff.length;
  } else if (names.length) {
    starts.open+=names.length;
    console.log(file,"restart scope open",names.join(", "));
  }
  for (const operation of methods) {
    const rule=proof?.writes.find(r=>r.operation===operation);
    const n=rule?.upperBound ?? null;
    console.log(file,operation,n ?? "open");
    totals.methods++;
    if (n===null) totals.open++;
    else bounds.set(n,(bounds.get(n)??0)+1);
  }
}
console.log(JSON.stringify({...totals,starts,bounds:Object.fromEntries(bounds)}));

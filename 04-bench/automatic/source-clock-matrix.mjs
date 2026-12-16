// Can the paired search find a legal common dispatch and first
// answer when only the second answer exposes the difference?
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const parcel = readFileSync(new URL("./scales.gamma",import.meta.url),"utf8");
const tests = { "<=":(a,b) => a <= b, "==":(a,b) => a === b, ">=":(a,b) => a >= b };

// All integer times from creation until the tie. The alarm closes
// admission if the worker first pumps at 11. An ordinary answer must
// beat its budget. A timeout must use exactly the whole budget.
function oracle(accept,limit,budget,timeout) {
  const schedules = new Set();
  for (let pump = 0; pump < 11; pump++) for (let first = pump; first <= 11; first++) {
    if (first - pump >= 2 || !accept(first,limit)) continue;
    if (timeout ? 11 - pump !== budget : 11 - pump >= budget) continue;
    schedules.add([pump,first,11].join("/"));
  }
  return schedules;
}

const dir = mkdtempSync(join(tmpdir(),"gamma-scale-matrix-"));
const files = ["a.gamma","b.gamma"].map(name => join(dir,name));
const tally = { pairs:0, feasible:0, reproduced:0, infeasible:0 };
try {
  for (const [op,accept] of Object.entries(tests)) for (const limit of [0,5,6,7,10]) {
    for (const budget of [3,5,11]) for (const timeout of [false,true]) {
      const label = JSON.stringify({ op,limit,budget,timeout });
      const allowed = oracle(accept,limit,budget,timeout);
      const before = parcel.replace("now <= w.deadline - 4ms","now " + op + " w.deadline - " + (11-limit) + "ms")
        .replace("timeout: 5ms","timeout: " + budget + "ms");
      const after = timeout ? before.replace("exit::TimedOut => enter Held",
        "exit::TimedOut => { if w.weighed && now == w.deadline { enter Done } else { enter Held } }")
        : before.replace("|| now >= w.deadline","|| now > w.deadline");
      assert.notEqual(before,after,label);
      writeFileSync(files[0],before);
      writeFileSync(files[1],after);
      const proofs = files.map(file => sourceFacts(gamma,file));
      for (const p of proofs) assert.equal(p.status,"proved",p.error);
      const r = await sourcePair(gamma,files,{ compatibility:{status:"compatible"}, proof:{status:"unverified"},
        previousInduction:proofs[0], currentInduction:proofs[1] });
      assert.ok(!r.error,r.error);
      tally.pairs++;
      if (allowed.size) tally.feasible++;
      else tally.infeasible++;
      assert.equal(!!r.change,allowed.size > 0,label);
      if (!r.change) continue;
      const { path,before:old,after:now,inputs } = r.change;
      assert.deepEqual([path,old,now],timeout ? ["result.tag","Held","Done"] : ["done",true,false],label);
      const [start,a,b] = inputs;
      assert.equal(inputs.length,3,label);
      assert.equal(start.atMs,0,label);
      assert.deepEqual(a.event,{ kind:"Scale.weigh.entry::Weight",attemptId:1,claimGen:1,payload:3127 },label);
      assert.deepEqual(b.event,{ kind:timeout ? "Scale.weigh.exit::TimedOut" : "Scale.weigh.exit::Weight",
        attemptId:2,claimGen:1,...(!timeout && { payload:3127 }) },label);
      assert.equal(b.claimAtMs,undefined,label);
      assert.ok(allowed.has([a.claimAtMs ?? 0,a.atMs,b.atMs].join("/")),label);
      tally.reproduced++;
    }
  }
  console.log(tally);
  assert.equal(tally.pairs,90);
  assert.equal(tally.feasible,50);
  assert.equal(tally.reproduced,tally.feasible);
} finally { rmSync(dir,{ recursive:true,force:true }); }

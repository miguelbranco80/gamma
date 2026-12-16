// All three-value retry tables. The independent oracle tries Finish
// at every distinct saved value, then advances once. Finish preserves
// that value on failure. A repeated value exhausts every possible exit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerClosure } from "../../compiler/bin/model/caller-exits.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";

const bin = process.env.GAMMA ?? resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = (a,b,c,goal) => `module Retry
version 1
type Stage = Int where self >= 0 && self <= 2
event { Adjust Finish }
states v1 { Waiting(Stage) terminal Done }
machine Retry {
  init(first: Stage) => enter Waiting(first)
  state Waiting(n) {
    on Adjust => {
      if n == 0 { stay Waiting(${a}) } else {
        if n == 1 { stay Waiting(${b}) } else { stay Waiting(${c}) }
      }
    }
    on Finish => {
      if n == ${goal} { enter Done } else { stay Waiting(n) }
    }
  }
}`;

const dir = mkdtempSync(join(tmpdir(),"gamma-exits-"));
const file = join(dir,"retry.gamma");
const totals = {programs:0,starts:0,inputs:0,closed:0,repeat:0,oneCall:0,later:0,answers:0};
const values = [0,1,2];
try {
  for (const a of values) for (const b of values) for (const c of values) for (const goal of values) {
    writeFileSync(file,source(a,b,c,goal));
    const p = await enforcedProgram(bin,file);
    const {machine} = await enforcedProgram(bin,file,p);
    const plan = inductionPlan(bin,file,p.info.digest);
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"matrix",nowMs:()=>0});
    totals.programs++;
    try {
      for (const first of values) {
        const id = String(first), reached = new Set();
        db.createInstance(machine,id,{first});
        totals.starts++;
        const initial = {state:db.getState(id).state,context:db.getContext(id)};
        let n = first, closed = true;
        while (!reached.has(n)) {
          reached.add(n);
          const answer = db.dispatchEvent(machine,id,{kind:"Finish"}).state;
          totals.inputs++;
          if (n===goal) {
            assert.equal(answer.tag,"Done");
            totals[reached.size===1 ? "oneCall" : "later"]++;
            closed = false;
            break;
          }
          assert.deepEqual(answer,{tag:"Waiting",value:n});
          n = [a,b,c][n];
          const moved = db.dispatchEvent(machine,id,{kind:"Adjust"}).state;
          totals.inputs++;
          assert.deepEqual(moved,{tag:"Waiting",value:n});
        }
        const result = callerClosure(plan,p,initial);
        assert.equal(!!result,closed,JSON.stringify({a,b,c,goal,first}));
        if (!closed) continue;
        totals.closed++;
        if (reached.size>1) totals.repeat++;
        const replay = spawnSync("z3",["-in","-smt2"],{input:result.script,encoding:"utf8",timeout:10000});
        assert.equal(replay.status,0,replay.stderr);
        assert.deepEqual(replay.stdout.trim().split(/\s+/),["sat","sat","unsat"]);
        totals.answers += 3;
      }
    } finally { db.close(); }
  }
  console.log(totals);
} finally { rmSync(dir,{recursive:true,force:true}); }

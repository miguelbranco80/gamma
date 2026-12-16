// Cross-check each proposed class against independent SQLite executions.
// For the retry tables, trying every Finish and following Adjust until a
// repeated saved value exhausts all possible caller sequences.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerExits } from "../../compiler/bin/model/caller-exits.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { liveWork } from "../../compiler/bin/model/live-work.mjs";
import { stripped } from "./bare.mjs";

const bin = process.env.GAMMA ?? resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir = mkdtempSync(join(tmpdir(),"gamma-classes-"));
const totals = {programs:0,certificates:0,answers:0};
async function study(source,paths) {
  const file = join(dir,"case-"+(++totals.programs)+".gamma");
  writeFileSync(file,source);
  const p = await program(bin,file);
  const waits = callerExits(p,liveWork(bin,p));
  assert.ok(waits);
  for (const path of paths) {
    let frame;
    for (const [i,input] of path.entries()) {
      const next = advance(p,frame,input).frame;
      assert.ok(next);
      waits.observe(frame,next,path.slice(0,i+1));
      frame = next;
    }
  }
  const out = file+".out";
  mkdirSync(out);
  const result = await waits.check(bin,file,out);
  assert.equal(result.status,"sampled",result.error);
  assert.deepEqual(result.skipped,[]);
  const [row] = result.rows;
  assert.ok(row.closed && row.exit);
  for (const proof of [row.closed.proof,row.closed.wider?.proof]) if (proof) {
    const answers = execFileSync("z3",[join(out,proof.file)],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,proof.expected);
    totals.certificates++;
    totals.answers += answers.length;
  }
  const {machine} = await enforcedProgram(bin,file,await enforcedProgram(bin,file));
  return {machine,row};
}

const count = 30;
const split = stripped("04-bench/exp2-payout/intro/review.gamma")
  .replace("self > 0","self > 0 && self <= "+count)
  .replace("event { Recheck }","event { Recheck { cents: Cents } }")
  .replace(/on Recheck => \{([^}]+)\}/,"on Recheck(e) => { if condition { $1 } else { stay NeedsReview } }");
const payment = cents=>[{atMs:0,init:{id:"job",cents}},
  {atMs:0,event:{kind:"Bank.pay::TimedOut",attemptId:1,claimGen:1}},
  {atMs:0,event:{kind:"Bank.lookup::Missing",attemptId:2,claimGen:1}},
  {atMs:0,event:{kind:"Recheck",payload:{cents:1}}}];
const payouts = {starts:0,events:0,exits:0,closed:0};
async function payments(parts) {
  const rule = parts===2 ? "e.cents == cents - e.cents" : "e.cents * "+parts+" == cents";
  const {machine,row} = await study(split.replace("condition",rule),[payment(1),payment(parts)]);
  assert.deepEqual(row.closed.wider?.condition,{key:"start.cents",op:"notMultipleOf",value:parts});
  let now = 0;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"payout",nowMs:()=>now});
  try {
    for (let cents=1; cents<=count; cents++) {
      let resumed = false;
      for (let part=1; part<=count; part++) {
        const id = String(++payouts.starts);
        now = 0;
        db.createInstance(machine,id,{id,cents});
        for (const [op,answer] of [["Bank.pay","TimedOut"],["Bank.lookup","Missing"]]) {
          const [cmd] = db.claimPendingOutbox(id,now,machine.protocol.command);
          assert.equal(cmd.kind,op);
          if (answer==="TimedOut") now += cmd.timeoutMs;
          db.dispatchEvent(machine,id,{kind:op+"::"+answer,attemptId:cmd.attemptId,claimGen:cmd.claimGen});
          payouts.events++;
        }
        assert.deepEqual(db.getState(id).state,{tag:"NeedsReview"});
        const state = db.dispatchEvent(machine,id,{kind:"Recheck",payload:{cents:part}}).state;
        payouts.events++;
        const success = parts*part===cents;
        assert.equal(state.tag,success ? "Checking" : "NeedsReview");
        assert.deepEqual(db.claimPendingOutbox(id,now,machine.protocol.command).map(c=>c.kind),success ? ["Bank.lookup"] : []);
        if (success) { resumed = true; payouts.exits++; }
      }
      assert.equal(!resumed,cents%parts!==0);
      if (!resumed) payouts.closed++;
    }
  } finally { db.close(); }
}

const stages = (a,b,c)=>`module Retry
version 1
type Count = Int where self >= 0 && self <= 8
event { Adjust Finish { part: Count } }
states v1 { Waiting(Count) terminal Done }
machine Retry {
  init(first: Count) => enter Waiting(first)
  state Waiting(n) {
    on Adjust => {
      if n == 3 { stay Waiting(${a}) } else {
        if n == 5 { stay Waiting(${b}) } else {
          if n == 7 { stay Waiting(${c}) } else { stay Waiting(n) }
        }
      }
    }
    on Finish(e) => {
      if e.part == n - e.part { enter Done } else { stay Waiting(n) }
    }
  }
}`;
const trial = first=>[{atMs:0,init:{first}},{atMs:0,event:{kind:"Finish",payload:{part:1}}}];
const retry = {starts:0,events:0,closed:0,immediate:0,later:0,maxCalls:0,widened:0,retained:0};
async function table(a,b,c) {
  const {machine,row} = await study(stages(a,b,c),[trial(1),trial(2)]);
  assert.deepEqual(row.closed.facts,[{key:"saved",equal:true,value:1}]);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"table",nowMs:()=>0});
  let allOddStuck = true;
  try {
    for (let first=0; first<=8; first++) {
      const id = String(++retry.starts), seen = new Set();
      db.createInstance(machine,id,{first});
      let n = first, escaped = false;
      while (!seen.has(n) && !escaped) {
        seen.add(n);
        for (let part=0; part<=8; part++) {
          const after = db.dispatchEvent(machine,id,{kind:"Finish",payload:{part}}).state;
          retry.events++;
          if (2*part===n) {
            assert.equal(after.tag,"Done");
            escaped = true;
            break;
          }
          assert.deepEqual(after,{tag:"Waiting",value:n});
        }
        if (escaped) break;
        n = ({3:a,5:b,7:c})[n] ?? n;
        const next = db.dispatchEvent(machine,id,{kind:"Adjust"}).state;
        retry.events++;
        assert.deepEqual(next,{tag:"Waiting",value:n});
      }
      if (!escaped) retry.closed++;
      else if (first%2===0) retry.immediate++;
      else {
        retry.later++;
        retry.maxCalls = Math.max(retry.maxCalls,seen.size);
        allOddStuck = false;
      }
    }
  } finally { db.close(); }
  assert.equal(!!row.closed.wider,allOddStuck,JSON.stringify({a,b,c}));
  if (allOddStuck) {
    retry.widened++;
    assert.deepEqual(row.closed.wider.condition,{key:"saved",op:"notMultipleOf",value:2});
  } else retry.retained++;
}

try {
  for (const parts of [2,3,4,5,6,7,8,9,11,12,13]) await payments(parts);
  console.log({payouts});
  const targets = [1,3,5,7,8];
  for (const a of targets) for (const b of targets) for (const c of targets) await table(a,b,c);
  console.log({retry,totals});
} finally { rmSync(dir,{recursive:true,force:true}); }

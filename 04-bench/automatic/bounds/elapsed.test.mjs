import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { inductionPlan } from "../../../compiler/bin/model/induction.mjs";
import { issueCutoffs } from "../../../compiler/bin/model/issue-cutoff.mjs";
import { hash,json } from "../../../compiler/bin/model/load.mjs";
import { stripped } from "../bare.mjs";
import { prove } from "./elapsed.mjs";

const compiler = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const dispatch = `module Depot
version 1
external Van {
  send collect(timeout: Duration,safe_until: Instant) -> Loaded | TimedOut | UncertainCrash | Expired
}
states v1 { Loading(Instant) Cooling(Instant) Waiting(Instant) terminal Done }
machine Depot uses Van {
  init() => {
    let end = now + 14ms
    send Van.collect(timeout: 1ms,safe_until: end)
    enter Loading(end)
  }
  state Loading(end) {
    on Van.collect::{Loaded | Expired} => enter Done
    on Van.collect::{TimedOut | UncertainCrash} => enter Cooling(end)
  }
  state Cooling(end) after 2ms => Cool {
    on Cool => enter Waiting(end)
  }
  state Waiting(end) after 5ms => Retry {
    on Retry => if now >= end { enter Done } else {
      send Van.collect(timeout: 1ms,safe_until: end)
      enter Loading(end)
    }
  }
}`;

async function example(t,source=dispatch) {
  const dir = mkdtempSync(join(tmpdir(),"elapsed-lean-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  if (source.includes("approval.gamma"))
    writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const result = await issueCutoffs(compiler,file,undefined,dir);
  assert.ok(result.elapsed?.rows.length || result.eligible?.rows.length,result.error ?? result.status);
  return {dir,file,result};
}

test("independently check the six-day payout claim, even with no saved queries or examples",async t=>{
  const source = stripped("04-bench/exp2-payout/payout.gamma").replace("p.attempts + 1","1");
  const {dir,file,result} = await example(t,source);
  const review = join(dir,"review.json"),out = join(dir,"proof");
  const {elapsed,program,windows} = result;
  writeFileSync(review,JSON.stringify({evidence:{currentCutoffs:{elapsed,program,windows}}}));
  const text = execFileSync(process.execPath,["--disable-warning=ExperimentalWarning",join(import.meta.dirname,"elapsed.mjs"),
    file,review,out],{encoding:"utf8"});
  assert.match(text,/Bank.bank_payout at most 103680 queued/);
  const report = json(join(out,"report.json"));
  assert.deepEqual(report.axioms,[]);
  const [r] = report.requests;
  assert.equal(r.upperBound,103680);
  for (const [file,digest] of [["Elapsed.lean",report.source],["dates-0.smt2",r.dates],["graph-0.json",r.graph]])
    assert.equal(hash(readFileSync(join(out,file))),digest);
  assert.equal(execFileSync("z3",[join(out,"dates-0.smt2")],{encoding:"utf8"}).trim(),"sat\nunsat");
  assert.doesNotMatch(readFileSync(join(out,"Elapsed.lean"),"utf8"),/Payout|Bank|RetryWait/);
});

test("the second clock adds to the first one, a retry exactly at the cutoff changes the answer",async t=>{
  for (const [op,cap] of [[">=",2],[">",3]]) {
    const {dir,file,result} = await example(t,dispatch.replace(">=",op));
    const out = join(dir,"proof");
    const report = await prove(file,result,out);
    assert.deepEqual(report.requests.map(r=>[r.measure,r.upperBound]),[["queued",cap],["handoffs",2]]);
    assert.deepEqual(report.axioms,[]);
    const g = json(join(out,"graph-0.json"));
    assert.deepEqual([g.entryLowerMs.Waiting,g.spacingMs,g.inclusive],[2,7,cap===3]);
    assert.deepEqual(g.edges.filter(e=>e.delay).map(e=>e.delay).sort(),[2,5,5]);
  }
});

test("Lean declines an undercount, imaginary spacing, missing state or missing delay",async t=>{
  const {dir,file,result} = await example(t);
  for (const [label,mutate] of Object.entries({
    cap:r=>r.upperBound--,interval:r=>r.spacingMs++,credit:r=>r.entryLowerMs.Waiting++,
    live:r=>delete r.entryLowerMs.Waiting,alarm:r=>r.timers.pop(),
  })) {
    const f = structuredClone(result);
    mutate(f.elapsed.rows[0]);
    const out = join(dir,label);
    await assert.rejects(prove(file,f,out),/Lean rejected/);
    assert.match(readFileSync(join(out,"lean.log"),"utf8"),/decide/);
  }
});

test("bind to the supplied build and recheck it even after a digest has been changed to match",async t=>{
  const {dir,file,result} = await example(t);
  for (const [label,text,reason] of [
    ["delay",dispatch.replace("5ms","4ms"),/Timer declaration/],
    ["equality",dispatch.replace(">=",">"),/all later guards/],
    ["date",dispatch.replace("14ms","15ms"),/first date/],
    ["saved",dispatch.replace("enter Cooling(end)","enter Cooling(end + 1ms)"),/first date/],
    ["unreachable",dispatch.replace("enter Cooling(end)","enter Waiting(end)"),/Entry differs/],
    ["shortcut",dispatch.replace("enter Cooling(end)",
      "if now == 3 { enter Waiting(end) } else { enter Cooling(end) }"),/Lean rejected/],
    ["deferred",dispatch.replace("state Loading(end) {","state Loading(end) { defer Retry"),/Timer can be replayed/],
  ]) {
    writeFileSync(file,text);
    await assert.rejects(prove(file,result,join(dir,label)),/Program changed/);
    const f = structuredClone(result);
    f.eligible.digest = f.elapsed.digest = f.program.digest = inductionPlan(compiler,file).digest;
    await assert.rejects(prove(file,f,join(dir,label)),reason,label);
  }
});

test("the ticket desk can keep queueing. Even a slower fourth dispatch cannot pass the gate",async t=>{
  const source=readFileSync(join(import.meta.dirname,"../handoff/ticket.gamma"),"utf8");
  const {dir,file,result} = await example(t,source);
  assert.equal(result.elapsed,undefined);
  const dest=join(dir,"proof");
  const report=await prove(file,result,dest);
  assert.deepEqual(report.requests.map(r=>[r.theorem,r.measure,r.upperBound]),[["handoffs0","handoffs",3]]);
  assert.deepEqual(report.axioms,[]);
  const wrong=structuredClone(result);
  wrong.eligible.rows[0].upperBound=2;
  await assert.rejects(prove(file,wrong,join(dir,"few")),/Lean rejected/);
  // Reusing the same argument to count *all* requests would require
  // an expiry guard which this program intentionally lacks.
  const forged=structuredClone(result);
  forged.elapsed=forged.eligible;
  delete forged.eligible;
  forged.elapsed.rows[0].inclusive=false;
  await assert.rejects(prove(file,forged,join(dir,"all")),/all later guards/);
  writeFileSync(file,source.replace("timeout: 3ms, safe_until: closes)\n      enter",
    "timeout: 3ms, safe_until: now + 12ms)\n      enter"));
  const next=inductionPlan(compiler,file).digest;
  assert.notEqual(next,result.program.digest);
  result.program.digest=result.eligible.digest=next;
  await assert.rejects(prove(file,result,join(dir,"renewed")),/first date/);
});

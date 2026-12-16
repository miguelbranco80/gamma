import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { allRefused,checkFailures,limits } from "../../compiler/bin/model/failure-guards.mjs";
import { invoke } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const sensor=`module SensorReading
version 1
external Sensor { send readonly read(timeout: Duration) -> Reading(Int) | TimedOut }
states v1 { Waiting terminal Done(Int) }
machine SensorReading uses Sensor {
  init() => { send Sensor.read(timeout: 3s) enter Waiting }
  state Waiting {
    on Sensor.read::Reading(n) => enter Done(42 / n)
    on Sensor.read::TimedOut => enter Done(0)
  }
}
contract { enforce positive on Sensor.read::Reading(n) => n > 0 }`;
function review(t,source,both=false) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-refused-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  const cmd=invoke(dir,bin,["review",file,...(both?[file]:["--brief"]),"--out","report"]);
  // A guard that rejects a possible reply still deserves review.
  assert.equal(cmd.status,1,cmd.stderr+cmd.stdout);
  const report=JSON.parse(readFileSync(join(dir,"report/report.json")));
  const e=report.evidence;
  return {file,e,status:report.status,out:cmd.stdout,run:e.currentExecutions};
}

test("zero fails the calculation only with the rule omitted. Both review modes still block CI",t=>{
  for (const both of [false,true]) {
    const {e,out,status,run}=review(t,sensor,both);
    assert.equal(status,"review",out);
    assert.match(out,/With rules off, the sample hit division by zero/);
    assert.match(out,/Rule positive .* refused Sensor.read::Reading\(0\)/);
    assert.doesNotMatch(out,/Execution failed|execution failed/);
    assert.equal(run.status,"failed");
    assert.equal(run.firstFailure.replayed,true);
    assert.equal(run.withGuards.status,"refused");
    assert.ok(allRefused(run));
    assert.equal(e.currentExpressions.afterAdmission.checks[0].status,"proved");
    const [blocked]=run.withGuards.refusals;
    assert.equal(blocked.attempts,1);
    assert.equal(blocked.state,"Waiting");
    assert.equal(blocked.rule.name,"positive");
    assert.equal(blocked.prefix.at(-1).event.payload,0);
    if (both) assert.ok(allRefused(e.previousExecutions));
  }
});

test("a later accepted failure beats an earlier refusal, even if the first example was blocked",t=>{
  const changed=sensor.replace("enter Done(42 / n)","{ if n == 0 { enter Done(42 / n) } else { enter Done(42 / (n - 1)) } }");
  const {out,status,run}=review(t,changed);
  assert.equal(status,"failed",out);
  assert.ok(run.explored.failed>=2);
  assert.equal(run.withGuards.status,"repeated");
  assert.equal(run.withGuards.failure.trace.at(-1).event.payload,1);
  assert.equal(allRefused(run),false);
  assert.doesNotMatch(out,/SQLite refused all/);
});

test("an omitted guard can conceal the same zero on a clock, or prevent the entire launch",t=>{
  const guarded=sensor.replace("=> enter Done(0)","=> enter Done(42 / 0)");
  const timed=review(t,guarded);
  assert.equal(timed.status,"failed");
  assert.equal(timed.e.currentExpressions.firstFailure.event,"Sensor.read::TimedOut");
  const blocked=review(t,sensor.replace("enforce positive","enforce none on Sensor.read() => false\n  enforce positive"));
  assert.equal(blocked.status,"failed",blocked.out);
  assert.equal(blocked.e.guardDomain.blockedStart,"Sensor.read");
});

test("partial evidence, changed builds and exhausted budgets cannot downgrade a failure",async t=>{
  const {run,file}=review(t,sensor);
  const {program,firstFailure:failure}=run;
  const fresh=await checkFailures(bin,file,program,[failure,failure],2);
  assert.equal(fresh.refusals.length,1);
  assert.equal(fresh.refusals[0].histories,2);
  assert.equal(fresh.checked,2);
  const partial=await checkFailures(bin,file,program,[failure],limits.histories+1);
  assert.equal(partial.status,"incomplete");
  assert.equal(allRefused({...run,withGuards:partial}),false);
  assert.equal(allRefused({...run,disagreement:{}}),false);
  assert.equal(allRefused({...run,explored:{failed:2}}),false);
  writeFileSync(file,sensor.replace("n > 0","n >= 0"));
  const stale=await checkFailures(bin,file,program,[failure],1);
  assert.equal(stale.status,"incomplete");
  assert.match(stale.reason,/Different build/);
});

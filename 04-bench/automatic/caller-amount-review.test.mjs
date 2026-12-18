import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,readdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {callerAmountLines} from "../../compiler/bin/model/caller-amount-text.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const {files}=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"../field-trial/replay.mjs"),"packet"]));
for (const [name,which,n] of [["baseline","previous",1],["2ee88a2a2979","first",0]])
  test("one file shows which reading survived a correction · "+which,t=>{
    const {dir}=fixture(t,files[name+".gamma"]);
    assert.deepEqual(readdirSync(dir),["only.gamma"]);
    const text=execFileSync(gamma,["review","only.gamma","--out","audit","--brief"],
      {cwd:dir,encoding:"utf8",timeout:180000});
    const out=join(dir,"audit"),r=JSON.parse(readFileSync(join(out,"report.json")));
    assert.equal(r.status,"analyzed");
    assert.equal(r.evidence.callerAmounts?.status,"analyzed",r.evidence.callerAmounts?.error);
    assert.ok(text.includes("lower of "+which+" and current Count.birds with Count.species = start.species"));
    assert.ok(text.includes("differ on Count.observer."));
    assert.ok(text.includes("Count.birds [0, 1] queued 0. Inserting 1 before the last submission queued "+n+"."));
    assert.ok(text.trim().split("\n").every(line=>line.length<=128));
    assert.equal(callerAmountLines(r.evidence,out,true).length,3);
    writeFileSync(join(out,"current","caller-amounts-0.smt2"),"(check-sat)");
    assert.deepEqual(callerAmountLines(r.evidence,out),[]);
    assert.doesNotMatch(brief(r,out),/and current Count.birds/);
  });

test("the same review can locate an early discarded correction and a later display edit",t=>{
  const source=files["2ee88a2a2979.gamma"].replace("Some(s.entry.birds)",
    "Some(if s.entry.birds > 0 { s.entry.birds - 1 } else { 0 })");
  const {dir}=fixture(t,source),out=join(dir,"audit");
  const text=execFileSync(gamma,["review","only.gamma","--out",out,"--brief"],
    {cwd:dir,encoding:"utf8",timeout:180000});
  assert.match(text,/lower of first and current Count.birds/);
  assert.match(text,/Inserting 1 before the last submission queued 0/);
  assert.match(text,/99 directly and after timeout/);
  assert.match(text,/max\(0, Atlas\.submit\.entry\.birds − 1\)/);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(brief(report,out),text.trim());
  assert.ok(text.trim().split("\n").every(s=>s.length<=128));
});

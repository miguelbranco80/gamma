import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {calculationBrief} from "../../compiler/bin/model/calculation-brief.mjs";
import {edits} from "../sprint/edits.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=readFileSync(join(import.meta.dirname,"../sprint/packet/baseline.gamma"),"utf8");
function review(t,text) {
  const {file,dir}=fixture(t,text);
  const out=join(dir,"report");
  const stdout=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(brief(r,out),stdout.trimEnd());
  assert.ok(stdout.trimEnd().split("\n").every(x=>x.length<=128),stdout);
  assert.equal(r.status,"analyzed");
  return {r,text:stdout,digest:r.evidence.currentInduction.digest};
}

test("connect integer domains, opening, cutoff, ties, alarm, reply and displayed numbers",t=>{
  const {r,text,digest}=review(t,source);
  assert.equal(calculationBrief(r,digest).length,8);
  assert.match(text,/start.first and input.run accept elapsed 1\.\.600000, misses 0\.\.20/);
  assert.match(text,/saved = start time \+ 90s/);
  assert.match(text,/original Finish timer, due time and saved date\. It can fire late/);
  assert.match(text,/input.bib = start.bib and input.heat = start.heat/);
  assert.match(text,/B = input.run.elapsed \+ \(input.run.misses × 2500\)/);
  assert.match(text,/now < saved and \(B < A or \(B = A and input.run.misses < start.first.misses\)\)/);
  assert.match(text,/Finish alarm 90s → Sending \(1, A\).*Timeout 5s/);
  assert.match(text,/Sending shows "Sending" and ignores Second. Board.post ≤ 1 adapter call across restarts/);
  assert.match(text,/attempt, bib, heat, millis match the stored values/);
  assert.match(text,/TimedOut, UncertainCrash → "Check desk". "Posted" shows stored attempt, millis. Else both 0/);
  assert.match(text,/one owner.*Providers may see duplicates/);
  assert.match(text,/terminal commit.*preserve v1 for the same instance/);
  assert.deepEqual(r.evidence.finalReads.replay.samples.map(x=>x.state.tag).sort(),["CheckDesk","Posted","Rejected"]);
  assert.match(text,/No dispatch cutoff\. Timeout starts at dispatch\. Abandoned write claim → UncertainCrash/);
  assert.doesNotMatch(text,/Queues can expire/);
  const {caller,later}=r.evidence.eventOpening.example;
  assert.notEqual(later.input.event.eventId,caller.input.event.eventId);
  assert.deepEqual(later.state,caller.state);
  assert.deepEqual(later.attempts,[{attemptId:1,status:"Pending"}]);
  assert.equal(later.decisions[0].ignored,true);
  assert.deepEqual(calculationBrief(r,"wrong"),[]);
  for (const damage of [
    e=>e.eventOpening.example.later.decisions[0].ignored=false,
    e=>e.eventCoverage.rows.pop(),
    e=>e.eventRules.rows[0].claim.cells.pop(),
    e=>e.eventRules.rows[1].examples.pop(),
    e=>e.workerCalls.writes[0].upperBound=0,
    e=>e.replyCoverage.answers.pop(),
    e=>e.replyTables.rows[0].samples.pop(),
    e=>e.replyAssignments.rows[0].copies[0].shift(),
    e=>e.readSafety.versions[0].arms[2].evidence.formula.record.pop(),
    e=>e.currentExecutions.program.ignoredEnforcements=1
  ]) {
    const stale=structuredClone(r);
    damage(stale.evidence);
    assert.deepEqual(calculationBrief(stale,digest),[],String(damage));
    assert.doesNotMatch(brief(stale),/shows stored attempt/);
  }
});

test("a narrower range, missed comparison, fixed value and wrong label remain visible together",t=>{
  let changed=source;
  for (const {id,before,after} of edits) if (["7b458296b03b","b99f577a410a","59f2cb4ad94e","9f9eb5eee7f2"].includes(id))
    changed=changed.replace(before,after);
  const {text}=review(t,changed);
  assert.match(text,/elapsed 1\.\.599999/);
  assert.match(text,/Sending shows "Waiting"/);
  assert.match(text,/attempt, bib, millis match the stored values.*Skips heat/);
  assert.match(text,/shows attempt = 1, stored millis/);
  assert.match(text,/sent score.heat/);
});

test("different saved and queued answers survive renaming the method and the alarm",t=>{
  const {before,after}=edits.find(x=>x.id==="6096ab7fda49");
  const {r,text}=review(t,source.replace(before,after).replaceAll("Board","Book").replaceAll("post","put")
    .replaceAll("Finish","Stop").replaceAll("Second","Next").replace("after 90s","after 87s"));
  assert.match(text,/saved = start time \+ 90s/);
  assert.match(text,/On match save \(2, B\)/);
  assert.match(text,/On match queue \(1, A\).*Stop alarm 87s/);
  assert.match(text,/ignores Next. Book.put/);
  assert.doesNotMatch(text,/Both save and queue/);
  assert.match(text,/SQLite example · next\.attempt = 2 · Book\.put\.score\.attempt = 1/);
  r.evidence.recordAgreement.rows.find(x=>x.status==="different").example.changes[0].sent++;
  assert.doesNotMatch(brief(r),/SQLite example · next\.attempt/);
  assert.match(brief(r),/On match queue \(1, A\).*Stop alarm 87s/);
});

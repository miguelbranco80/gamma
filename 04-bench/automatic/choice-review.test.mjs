// The public report must preserve the condition and the final tie.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { checkedChoices } from "../../compiler/bin/model/choice-law.mjs";
import { decisions } from "../../compiler/bin/model/decisions.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { fixture,gamma,prove,radioProgram } from "./choice-cases.mjs";

const desk = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
for (const [source,expected] of [
  [desk,"Select · If pier and hill would each win alone, Press.book.quote takes lower cents, then earlier ready, then pier."],
  [desk.replace("h.cents < p.cents || (h.cents == p.cents && h.ready < p.ready)",
    "h.ready < p.ready || (h.ready == p.ready && h.cents < p.cents)"),
    "Select · If pier and hill would each win alone, Press.book.quote takes earlier ready, then lower cents, then pier."],
  [radioProgram(),"Mix · If short_wave and fm would each win alone, Played takes higher peak_db, then lower lag, then fm."]
]) test("both short views include the whole rule · "+expected,t=>{
  const {dir,file} = fixture(t,source);
  const result = spawnSync(gamma,["review",file,"--out","report","--brief"],
    {cwd:dir,encoding:"utf8",timeout:120000});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.ok(result.stdout.trim().split("\n").some(s=>s.trim()===expected),result.stdout);
  assert.ok(result.stdout.trim().split("\n").every(s=>s.length<=128));
  const report = JSON.parse(readFileSync(join(dir,"report/report.json")));
  const {evidence} = report;
  const text=decisions(report).replace(/\s+/g," ");
  assert.ok(text.includes(expected),text);
  if (expected.startsWith("Mix")) {
    const {eventCoverage:c}=evidence;
    const row=c.rows.find(x=>x.event==="Mix");
    assert.deepEqual([row.status,row.examples,row.targets],["complete",5,5]);
    assert.equal(c.declaredReplies,0);
    assert.deepEqual(c.declaredReads,[]);
    assert.doesNotMatch(text,/rule incomplete|reply inventory|read formulas/);
    delete evidence.eventCoverage;
    const missing=decisions(report);
    assert.match(missing,/reply inventory/);
    assert.match(missing,/read formulas/);
    evidence.eventCoverage=c;
  }

  const {choices}=evidence;
  const [rule]=checkedChoices(choices,choices.digest);
  assert.equal(rule.message,expected);
  assert.ok(text.indexOf(rule.state)<text.indexOf(expected));
  assert.deepEqual(checkedChoices(choices,"another build"),[]);
  for (const damage of [
    r=>r.order.reverse(),r=>r.examples.pop(),r=>r.examples[1]=r.examples[0],
    r=>r.examples[0].runs.pop(),r=>r.examples[0].runs[0].before.tag="Other",
    r=>r.proof.expected.pop(),r=>r.tie=r.slots.find(x=>x!==r.tie),
  ]) {
    const altered=structuredClone(choices);
    damage(altered.rows[0]);
    assert.deepEqual(checkedChoices(altered,choices.digest),[]);
    // Recheck the triples and the solver answers even if recounted.
    const {evidence:stamp,...body}=altered;
    altered.evidence=hash(JSON.stringify(body));
    assert.deepEqual(checkedChoices(altered,choices.digest),[]);
  }
  assert.equal(evidence.choices.digest,evidence.currentInduction.digest);
  prove(evidence.choices,join(dir,"report/current"),["sat","sat","sat","sat","sat","unsat"]);
});

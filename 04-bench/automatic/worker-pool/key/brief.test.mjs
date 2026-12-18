import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {correctionLines} from "../../../../compiler/bin/model/correction-text.mjs";
import {invoke} from "../../bare.mjs";
import {gamma} from "../../choice-cases.mjs";
import {programs} from "../variants.mjs";

test("single-file reports show changes in command, omitted command and acknowledgment",t=>{
  const root=mkdtempSync(join(tmpdir(),"worker-reports-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const summary={};
  for (const [name,source] of Object.entries(programs)) {
    const file=join(root,name+".gamma"),dir=join(root,name+"-brief");
    writeFileSync(file,source);
    const r=invoke(root,gamma,["review",file,"--brief","--out",dir]);
    assert.equal(r.status,0,r.stderr+r.stdout);
    const {evidence:e}=JSON.parse(readFileSync(join(dir,"report.json")));
    const lines=summary[name]=correctionLines(e,dir,true);
    assert.ok(lines.length && lines.length<=8);
    for (const s of lines) assert.ok(r.stdout.includes(s),s);
    const [q]=e.corrections.checks;
    if (name==="b1") {
      const other=q.contrasts.find(t=>t.requests.length===1);
      assert.deepEqual(other.calls,q.trials[0].calls);
      assert.deepEqual(other.commits.slice(0,-1),q.trials[0].commits.slice(0,-1));
      assert.equal(other.commits.at(-1).views.v1,"Recorded");
      assert.match(r.stdout,/3 → Recorded without a new request/);
      other.commits.at(-1).decisions[0].queued.push(2);
      assert.deepEqual(correctionLines(e,dir,true),[]);
    }
    if (name==="b2") assert.match(r.stdout,/Accepted 4, 5 → Recorded/);
    if (name==="b4") {
      assert.match(r.stdout,/≥ both latest and Busy/);
      assert.ok(q.contrasts.some(t=>t.observed.latest===0 && t.observed.sent>0 &&
        t.observed.offered.input!==t.observed.sent));
    }
  }
  assert.deepEqual(summary.base,summary.b3);
  const score=execFileSync(process.execPath,[join(import.meta.dirname,"../score.mjs"),root,"--json"],
    {encoding:"utf8",timeout:60000});
  const {conditionsInCorrectionProofs,correctionExamples}=JSON.parse(score);
  assert.equal(conditionsInCorrectionProofs,30);
  assert.deepEqual(correctionExamples.sort(),["b1.queue","b2.receipt","b4.source","b5.receipt","b6.busy"]);
});

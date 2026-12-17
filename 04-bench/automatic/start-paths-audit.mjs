// Compare the same TLC archive with identical ordinary, reply and event
// samples. A vertex already visited later can still be new at creation.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gamma} from "./choice-cases.mjs";
import {answerFields} from "../../compiler/bin/model/answer-replay.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan,sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {checkedStart,startRules} from "../../compiler/bin/model/start-replay.mjs";

const totals={programs:0,branching:0,withExamples:0,available:0,completed:0,decisions:0,
  initialVertices:0,initialTags:0,vertices:0,edges:0,views:0,endings:0};
assert.ok(process.argv.length>2,"Pass Gamma programs");
for (const file of process.argv.slice(2)) {
  totals.programs++;
  if (!inductionPlan(gamma,file).handlers.some(h=>h.from===null && h.routes.length>1)) continue;
  totals.branching++;
  const facts=sourceFacts(gamma,file);
  const starts=await startRules(gamma,file,facts.digest);
  assert.notEqual(starts?.status,"disagreement",starts?.error);
  if (!checkedStart(starts,facts.digest)) {console.log(file,"no examples");continue;}
  const answers=await answerFields(gamma,file,facts.digest);
  const events=await eventRules(gamma,file,facts.digest);
  const dir=mkdtempSync(join(tmpdir(),"gamma-init-"));
  try {
    const out=join(dir,"tlc");
    execFileSync(gamma,["verify",file,"--automatic","--out",out],{timeout:180000,maxBuffer:48<<20});
    const run=paths=>crosscheck(gamma,file,out,undefined,structuredClone(facts),undefined,undefined,
      structuredClone(answers),undefined,structuredClone(paths));
    const before=await run(events),after=await run({eventRules:events,startRules:starts});
    for(const row of [before,after]) assert.equal(row.status,"sampled",row.error??row.disagreement?.reason);
    const a=before.explored,b=after.explored,added=b.startPaths;
    for (const key of ["combinations","replyPaths","eventPaths"]) assert.deepEqual(a[key],b[key]);
    assert.deepEqual(before.truncated,after.truncated);
    assert.equal(added.available,starts.examples.length);
    assert.equal(b.tried-a.tried,added.attempts);
    assert.equal(b.decisions-a.decisions,added.decisions);
    assert.equal(b.starts-a.starts,added.completed);
    assert.equal(added.completed+added.skipped,added.available);
    assert.equal(b.possibleInitialVertices-a.possibleInitialVertices,added.additionalInitialVertices);
    assert.deepEqual(after.terminalCoverage.reached,
      [...before.terminalCoverage.reached,...added.additionalEndings].sort());
    const vertices=b.possibleVertices-a.possibleVertices,edges=b.possibleEdges-a.possibleEdges;
    const views=(after.publicCoverage?.matched??0)-(before.publicCoverage?.matched??0);
    assert.equal(edges,0); // TLC starts are initial states, not transitions.
    assert.ok(vertices>=0 && vertices<=added.additionalInitialVertices && views>=0);
    totals.withExamples++;
    for (const key of ["available","completed","decisions"]) totals[key]+=added[key];
    totals.initialVertices+=added.additionalInitialVertices;
    totals.initialTags+=added.additionalInitialStates.length;
    totals.vertices+=vertices;
    totals.edges+=edges;
    totals.views+=views;
    totals.endings+=added.additionalEndings.length;
    console.log(file,JSON.stringify({...added,vertices,edges,views}));
  } finally {rmSync(dir,{recursive:true,force:true});}
}
console.log(JSON.stringify(totals));

// Compare both samplers on *one* TLC graph and one set of reply examples.
// Histories can overlap. Count more samples separately from more coverage.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {inductionPlan,sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {eventJobs} from "../../compiler/bin/model/event-rules.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {answerFields} from "../../compiler/bin/model/answer-replay.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const totals={programs:0,branching:0,withExamples:0,histories:0,completed:0,inputs:0,
  decisions:0,edges:0,vertices:0,views:0,endings:0};
assert.ok(process.argv.length>2,"Pass Gamma programs");

for (const file of process.argv.slice(2)) {
  totals.programs++;
  if (!eventJobs(inductionPlan(bin,file)).length) continue;
  totals.branching++;
  const facts=sourceFacts(bin,file);
  const events=await eventRules(bin,file,facts.digest);
  const paths=checkedRules(events,facts.digest).flatMap(r=>[...r.examples,...(r.replays??[])]);
  if (!paths.length) {console.log(file,"no examples");continue;}
  const root=mkdtempSync(join(tmpdir(),"gamma-events-"));
  try {
    const out=join(root,"tlc");
    execFileSync(bin,["verify",file,"--automatic","--out",out],{timeout:180000,maxBuffer:48<<20});
    const answers=await answerFields(bin,file,facts.digest);
    const run=rules=>crosscheck(bin,file,out,undefined,structuredClone(facts),undefined,undefined,
      structuredClone(answers),undefined,rules);
    const before=await run(),after=await run(events);
    for (const report of [before,after]) assert.equal(report.status,"sampled",
      file+" "+(report.error??report.disagreement?.reason));
    const a=before.explored,b=after.explored,added=b.eventPaths;
    assert.deepEqual(b.replyPaths,a.replyPaths);
    assert.deepEqual(b.combinations,a.combinations);
    assert.equal(b.decisions-a.decisions,added.decisions);
    assert.equal(b.tried-a.tried,added.attempts);
    assert.equal(added.available,paths.length);
    assert.deepEqual(after.terminalCoverage.reached,
      [...before.terminalCoverage.reached,...added.additionalEndings].sort());
    if (added.completed===paths.length) assert.equal(added.attempts,
      paths.reduce((n,x)=>n+x.inputs.length+Number(!!x.afterPump),0));
    const edges=b.possibleEdges-a.possibleEdges,vertices=b.possibleVertices-a.possibleVertices;
    const views=(after.publicCoverage?.matched??0)-(before.publicCoverage?.matched??0);
    assert.ok([edges,vertices,views].every(n=>n>=0));
    totals.withExamples++;
    totals.histories+=paths.length;
    totals.completed+=added.completed;
    totals.inputs+=added.attempts;
    totals.decisions+=added.decisions;
    totals.edges+=edges;
    totals.vertices+=vertices;
    totals.views+=views;
    totals.endings+=added.additionalEndings.length;
    console.log(file,JSON.stringify({...added,edges,vertices,views}));
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
}
console.log(JSON.stringify(totals));

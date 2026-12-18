// Rebuild the independent read/answer checks for the historical programs.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {hash} from "../../compiler/bin/model/load.mjs";
import {requestEchoes,checkedEchoes,echoLines} from "../../compiler/bin/model/request-echoes.mjs";
import {exerciseEchoes} from "./echo-histories.mjs";
import {followEcho,continuationCounts} from "./echo-continuations.mjs";

const root=process.argv[2],bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert.ok(root,"Pass a historical single-file run");
const mode=process.argv[3],continued=[];
assert.ok(process.argv.length===3 || process.argv.length===4 && ["--histories","--continuations"].includes(mode));
const json=f=>JSON.parse(readFileSync(f));
const manifest=json(join(root,"manifest.json"));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const total={programs:manifest.length,sampled:0,proofs:0,fields:0,answers:0,results:{},named:0,unchanged:0,shown:0};
for (const {app,id,sourceSHA256,singleRecovery} of manifest) {
  const path=join(root,"single",app,id),file=join(path,"app.gamma");
  const run=json(join(path,"run.json"));
  assert.deepEqual(run.args,["review","app.gamma",...(singleRecovery?["--recover"]:[]),"--out",singleRecovery?"audit":"proof"]);
  const bytes=readFileSync(join(path,run.args.at(-1),"report.json"));
  assert.equal(hash(bytes),run.sha256);
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const e=JSON.parse(bytes).evidence,digest=e.currentExecutions?.program?.digest;
  if (!digest || e.currentExecutions.status!=="sampled") continue;
  total.sampled++;
  const dir=mkdtempSync(join(tmpdir(),"gamma-echo-"));
  try {
    const report=await requestEchoes(bin,file,digest,dir);
    if (!report) continue;
    assert.equal(report.status,"analyzed",app+"/"+id+" "+report.error);
    assert.equal(hash(readFileSync(file)),sourceSHA256);
    const copy=JSON.parse(JSON.stringify(report));
    const rows=checkedEchoes(copy,digest,dir);
    assert.deepEqual(rows,report.rows);
    const answers=execFileSync("z3",[join(dir,report.proof.file)],{encoding:"utf8",timeout:30000}).trim().split(/\s+/);
    assert.deepEqual(answers,report.proof.expected);
    // Each older claim groups all exits with this destination. Repeat it
    // for each matching exit here, including vacuous equalities.
    const earlier=e.currentAnswers;
    assert.ok(["analyzed","conditional"].includes(earlier.status));
    assert.equal(earlier.digest,digest);
    const original=join(path,run.args.at(-1),"current","answer-fields.smt2");
    assert.equal(earlier.proof.file,"answer-fields.smt2");
    assert.equal(hash(readFileSync(original)),earlier.proof.digest);
    assert.deepEqual(earlier.proof.expected,["sat","unsat"]);
    assert.deepEqual(execFileSync("z3",[original],{encoding:"utf8",timeout:30000}).trim().split(/\s+/),
      earlier.proof.expected);
    total.proofs++;
    total.answers+=answers.length;
    total.fields+=rows.length;
    for (const r of rows) {
      total.results[r.result]=(total.results[r.result]??0)+1;
      const destinations=earlier.rows.filter(q=>q.event===r.event && q.state===r.from &&
        q.to===r.to && q.lines.includes(r.line));
      assert.equal(destinations.length,1);
      const fields=destinations[0].fields.filter(f=>f.request===r.field && f.answer===r.field);
      assert.equal(fields.length,1);
      assert.ok(!destinations[0].excluded);
      const key=fields[0].comparison+"/"+r.result;
      (total.comparisons??={})[key]=(total.comparisons[key]??0)+1;
      if (r.requires) total.named++;
      if (r.exitChange==="excluded") total.unchanged++;
    }
    if (mode) {
      const follow=mode==="--continuations"?async (...args)=>{
        const outcome={app,id,...await followEcho(...args)};
        continued.push(outcome);
        console.log(JSON.stringify({continuation:outcome}));
      }:undefined;
      const counts=await exerciseEchoes(bin,file,digest,rows,dir,follow);
      const events=total.replay??={};
      for (const [k,n] of Object.entries(counts)) events[k]=(events[k]??0)+n;
      assert.equal(hash(readFileSync(file)),sourceSHA256);
    }
    const lines=echoLines(copy,digest);
    if (lines.length) total.shown++;
    if (lines.length) console.log(JSON.stringify({app,id,lines}));
  } finally {rmSync(dir,{recursive:true,force:true});}
}
assert.equal(total.proofs,100);
assert.equal(total.named,6);
assert.equal(total.unchanged,292);
assert.equal(total.shown,9);
assert.deepEqual(total.results,{same:386,unreachable:4,different:59,onlyIfEqual:2,open:481});
assert.deepEqual(total.comparisons,{
  "equal/same":268,"equal/unreachable":2,"different/different":30,
  "open/same":118,"open/different":29,"open/unreachable":2,"open/onlyIfEqual":2,"open/open":481,
});
if (total.replay) {
  assert.equal(total.replay.cancelled,2);
  assert.equal(total.replay.observed,928);
  assert.equal(total.replay.both,481);
  assert.equal(total.replay.switched,636);
}
if (mode==="--continuations") {
  assert.equal(continued.length,total.replay.storedDifferences);
  total.continued=continuationCounts(continued);
}
console.log(JSON.stringify(total));

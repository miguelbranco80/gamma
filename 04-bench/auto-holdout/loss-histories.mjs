// Test the remaining values with hand-written application schedules.
// Select questions only from freshly regenerated loss certificates.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {lossAnswerProof,checkedLossAnswers,checkedLossDetails} from "../../compiler/bin/model/loss-answer-proof.mjs";
import {lossExclusions} from "../../compiler/bin/model/loss-answer-text.mjs";
import {runSupply} from "./loss-history-supply.mjs";
import {runOthers} from "./loss-history-run.mjs";

const base=process.argv[2],bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert.ok(base,"Pass a historical single-file run");
const load=p=>JSON.parse(readFileSync(p));
const manifest=load(join(base,"manifest.json"));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const total={programs:manifest.length,sampled:0,proofs:0,questions:0,excluded:0,open:0,witnessed:0,
  programsWithExamples:0,histories:0,finished:0,solverAnswers:0,detailAnswers:0,kinds:{}};

for (const {app,id,sourceSHA256,singleRecovery} of manifest) {
  const path=join(base,"single",app,id),file=join(path,"app.gamma");
  const run=load(join(path,"run.json"));
  assert.deepEqual(run.args,["review","app.gamma",...(singleRecovery?["--recover"]:[]),"--out",singleRecovery?"audit":"proof"]);
  const bytes=readFileSync(join(path,run.args.at(-1),"report.json"));
  assert.equal(hash(bytes),run.sha256);
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const e=JSON.parse(bytes).evidence,digest=e.currentExecutions?.program?.digest;
  if (!digest || e.currentExecutions.status!=="sampled") continue;
  total.sampled++;
  const dir=mkdtempSync(join(tmpdir(),"gamma-loss-audit-"));
  try {
    const report=await lossAnswerProof(bin,file,e,dir);
    if (!report) continue;
    assert.equal(report.status,"analyzed",report.error);
    const copy=JSON.parse(JSON.stringify(report));
    const rows=checkedLossAnswers(copy,digest,dir);
    assert.deepEqual(rows,report.rows);
    assert.deepEqual(checkedLossAnswers(copy,"another",dir),[]);
    assert.deepEqual(checkedLossDetails(copy,"another",dir),[]);
    assert.deepEqual(rows,lossExclusions({...e,lossAnswers:copy},digest));
    function repeat(proof) {
      const answers=execFileSync("z3",[join(dir,proof.file)],{encoding:"utf8",timeout:30000}).trim().split(/\s+/);
      assert.deepEqual(answers,proof.expected);
      return answers.length;
    }
    total.solverAnswers+=repeat(report.proof);
    const details=checkedLossDetails(copy,digest,dir);
    if (report.details) {
      assert.equal(report.details.status,"analyzed",report.details.error);
      assert.deepEqual(details,report.details.rows);
      total.detailAnswers+=repeat(report.details.proof);
    }
    total.proofs++;
    total.questions+=rows.length;
    const open=rows.filter(r=>!r.excluded);
    total.excluded+=rows.length-open.length;
    total.open+=open.length;
    if (!open.length) continue;
    const program=await compile(bin,file);
    assert.equal(program.digest,digest);
    assert.equal(hash(readFileSync(file)),sourceSHA256);
    const operation=open[0].operation,matched=new Set();
    assert.ok(rows.every(x=>x.operation===operation && x.selector.view==="v1" && Array.isArray(x.selector.path)
      && x.selector.literal!==undefined && x.losses.every(l=>l.startsWith(operation+"::"))));
    const value=(view,query)=>query.path.reduce((v,k)=>v[k],view);
    const counts={};
    function record({terminal,loss,value:view,events},kind) {
      total.histories++;
      if (!terminal || !loss) return;
      total.finished++;
      const input=operation+"::"+loss;
      assert.ok(events.includes(input));
      for (const r of rows) {
        if (!r.losses.includes(input) || value(view,r.selector)!==r.selector.literal) continue;
        assert.equal(r.excluded,false,JSON.stringify({app,id,r,events,view}));
        if (matched.has(r)) continue;
        matched.add(r);
        counts[kind]=(counts[kind]??0)+1;
        total.kinds[kind]=(total.kinds[kind]??0)+1;
      }
    }
    const task={program,dir,operation,details,open,matched,record};
    const examples=app==="supply"?await runSupply(task):await runOthers(task);
    assert.equal(hash(readFileSync(file)),sourceSHA256);
    const missing=open.filter(x=>!matched.has(x));
    assert.deepEqual(missing,[],JSON.stringify({app,id,examples}));
    total.programsWithExamples++;
    total.witnessed+=matched.size;
    console.log(JSON.stringify({app,id,operation,counts,examples}));
  } finally {rmSync(dir,{recursive:true,force:true});}
}
assert.equal(total.open,total.witnessed);
assert.equal(total.questions,total.excluded+total.witnessed);
assert.equal(total.witnessed,563);
assert.deepEqual(total.kinds,{scripted:196,misfiled:1,sameValue:2,
  reference:271,identifier:9,emptyReference:26,wrongTransfer:2,refusal:56});
assert.equal(total.proofs,151);
assert.equal(total.questions,798);
console.log(JSON.stringify(total));

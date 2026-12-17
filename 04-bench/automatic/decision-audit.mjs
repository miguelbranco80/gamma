// Descriptive counts for the checked decision view. The normal CLI is
// the sole producer of the evidence. Keep all reports for inspection.
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {checkedEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedAnswers} from "../../compiler/bin/model/read-answers.mjs";
import {checkedStart} from "../../compiler/bin/model/start-replay.mjs";
import {decisionLines,decisions} from "../../compiler/bin/model/decisions.mjs";
import {globSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const [path,mode]=process.argv.slice(2);
assert(path && (!mode || mode==="--saved"),"Pass NEW_DIR, or DIR --saved to rerender");
const dir=resolve(path);
const files=globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()
  .filter(file=>/^(machine|task) /m.test(readFileSync(file,"utf8")));
if (mode) assert.deepEqual(JSON.parse(readFileSync(join(dir,"files.json"))),files);
else {
  mkdirSync(dir);
  writeFileSync(join(dir,"files.json"),JSON.stringify(files,null,2)+"\n");
}
const counts={files:files.length,rendered:0,starts:0,handlers:0,complete:0,reads:0,brief:0,decisions:0,full:0};
const heights=[];
for (const [i,file] of files.entries()) {
  const out=join(dir,String(i)),raw=join(out,"audit.txt");
  if (!mode) {
    const run=spawnSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:240000,maxBuffer:16<<20});
    assert.ifError(run.error);
    assert.ok([0,1,2].includes(run.status) && !run.stderr,file+" "+run.stderr);
    writeFileSync(raw,run.stdout);
  }
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.deepEqual(report.files,[file]);
  const e=report.evidence,d=e.currentInduction?.digest;
  if (d) assert.equal(inductionPlan(gamma,file,d).digest,d);
  const text=decisions(report,out);
  const n=text.split("\n").length;
  heights.push(n);
  if (decisionLines(report).length) counts.rendered++;
  const t=checkedEvents(e,d)?.totals;
  counts.handlers+=t?.handlers??0;
  counts.complete+=t?.complete??0;
  counts.starts+=Number(!!checkedStart(e.startRules,d));
  counts.reads+=checkedAnswers(e.readSafety,d).length;
  counts.brief+=brief(report,out).split("\n").length;
  counts.decisions+=n;
  counts.full+=readFileSync(raw,"utf8").trimEnd().split("\n").length;
  console.log(i,file,report.status,n);
}
heights.sort((a,b)=>a-b);
const central=i=>heights[Math.floor((heights.length-i)/2)];
console.log({...counts,min:heights[0],median:(central(1)+central(0))/2,max:heights.at(-1)});

// Count explicit remote handlers from the generated dispatch before
// invoking the check. Independently re-run each archived solver file.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {globSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedFollowups,followupAdmission} from "../../compiler/bin/model/followup-admission.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedRemoteCoverage,checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {gamma} from "./choice-cases.mjs";

const [path,argument,...list]=process.argv.slice(2);
const mode=argument==="--saved";
assert(path && (!argument || mode || argument==="--files" && list.length),
  "Pass NEW_DIR, NEW_DIR --files FILE... or the decision audit directory and --saved");
const dir=resolve(path);
const files=argument==="--files"?list:globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()
  .filter(file=>/^(machine|task) /m.test(readFileSync(file,"utf8")));
assert.equal(new Set(files).size,files.length);
if (mode) assert.deepEqual(JSON.parse(readFileSync(join(dir,"files.json"))),files);
else {
  mkdirSync(dir);
  writeFileSync(join(dir,"files.json"),JSON.stringify(files,null,2)+"\n");
}

const totals={programs:files.length,withReplies:0,handlers:0,complete:0,withoutViews:0,exits:0,excluded:0,
  cases:0,examples:0,buffered:0,certificates:0,reads:0,writes:0,alarms:0,fresh:0,reopens:0,abandoned:0,
  finalCommits:0,extended:0,bufferedRestarts:0,unreachable:0,followups:0,provedFollowups:0,peerFollowups:0,
  followupPrograms:0,queueOnly:0,followupSites:0,followupExamples:0,followupAnswers:0,advanceSites:0,
  prefixes:0,replacements:0,folds:0};
function verify(dir,proof) {
  const q=readFileSync(join(dir,proof.file),"utf8");
  assert.equal(hash(q),proof.digest);
  const answers=execFileSync("z3",["-in","-smt2"],{input:q,encoding:"utf8",timeout:15000});
  assert.deepEqual(answers.trim().split(/\r?\n/),proof.expected);
}
const keys=rows=>rows.map(({state,event,line})=>JSON.stringify([state,event,line])).sort();
for (const [i,file] of files.entries()) {
  const p=await enforcedProgram(gamma,file), digest=p.info.digest;
  const expected=Object.entries(p.machine.source.states).flatMap(([state,s])=>
    Object.entries(s.on).filter(([e])=>p.machine.inputs.replies.has(e)).map(([event,line])=>({state,event,line})));
  const folder=join(dir,String(i)), out=mode?join(folder,"current"):folder;
  let report,followups;
  if (mode) {
    const review=JSON.parse(readFileSync(join(folder,"report.json")));
    assert.deepEqual(review.files,[file]);
    report=review.evidence.remoteRules;
    followups=review.evidence.followupAdmission;
  } else {
    mkdirSync(folder);
    const result=await remoteRules(gamma,file,digest,out);
    if (result) {
      const path=join(out,"remote.json");
      writeFileSync(path,JSON.stringify(result,null,2)+"\n");
      report=JSON.parse(readFileSync(path));
    }
  }
  if (!expected.length) { assert.equal(report,undefined,file); continue; }
  const coverage=checkedRemoteCoverage(report,digest);
  assert.ok(coverage,file+" "+report?.error);
  assert.deepEqual(keys(coverage.rows),keys(expected),file);
  const valid=checkedRemoteRules(report,digest);
  // Build this denominator independently of the handler proof. Only
  // ordinary remote answers count. Include guards on the assigned queue.
  const guards=(p.layout.rules??[]).filter(g=>!g.reply);
  if (guards.length) {
    const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
    assert.equal(hash(raw.source),digest);
    const ordinary=new Set(raw.replySchema.operations.filter(op=>["read","write"].includes(op.mode))
      .flatMap(op=>op.tags.filter(t=>!["Expired","TimedOut","UncertainCrash"].includes(t)).map(t=>op.operation+"::"+t)));
    const candidates=[];
    for (const [state,event,line,,,exits] of raw.coverage) {
      if (!ordinary.has(event)) continue;
      const sites=exits.flatMap(x=>x[3]);
      const rules=guards.filter(g=>sites.some(([op])=>op===g.operation));
      if (!rules.length) continue;
      if (rules.every(g=>g.from)) totals.queueOnly++;
      candidates.push({state,event,line,requests:exits.map(x=>x[3].length)});
    }
    totals.followupPrograms+=Number(!!candidates.length);
    if (!mode) {
      const result=await followupAdmission(gamma,file,digest,out,report);
      if (result) {
        const path=join(out,"followups.json");
        writeFileSync(path,JSON.stringify(result)+"\n");
        followups=JSON.parse(readFileSync(path));
      }
    }
    assert.deepEqual(keys(followups?.rows??[]),keys(candidates),file);
    const admitted=checkedFollowups(followups,digest);
    totals.followups+=candidates.length;
    totals.provedFollowups+=admitted.length;
    if (p.machine.local) totals.peerFollowups+=candidates.length;
    for (const row of admitted) {
      const source=candidates.find(c=>c.line===row.line && c.event===row.event && c.state===row.state);
      assert.deepEqual(row.requests,source.requests,file);
      verify(out,row.proof);
      totals.followupAnswers+=row.proof.expected.length;
      totals.followupExamples+=row.examples.length;
      totals.followupSites+=row.sites.length;
      totals.advanceSites+=row.sites.filter(s=>s.advances).length;
    }
  }
  totals.withReplies++;
  for (const k of ["handlers","complete","exits","examples","alarms","excluded"]) totals[k]+=coverage.totals[k];
  console.log(i,file,valid.length+"/"+expected.length);
  for (const r of coverage.rows) if (!valid.includes(r))
    console.log("  open",r.state,r.event,r.reason);
  for (const row of valid) {
    const {proof,claim}=row;
    verify(out,proof);
    totals.certificates++;
    if (row.commit?.status==="proved") {
      verify(out,row.commit.proof);
      totals.finalCommits++;
      totals.prefixes+=Number(!!row.commit.prefix);
      totals.replacements+=Number(!!row.commit.replacement);
      totals.folds+=Number(!!row.commit.fold);
      totals.extended+=row.commit.extended.length;
    }
    totals.withoutViews+=Number(!Object.keys(p.views).length);
    totals.cases+=claim.cells.length;
    totals.buffered+=row.buffered?.length??0;
    totals.bufferedRestarts+=row.buffered?.filter(x=>x.recovery).length??0;
    totals.unreachable+=row.fifoExclusions?.goals.length??0;
    totals.fresh+=Number(!!claim.fresh);
    for (const c of claim.cells) for (const r of c.requests??(c.queue?[c.queue]:[])) {
      if (r.kind==="read") totals.reads++;
      if (r.kind==="write") totals.writes++;
    }
    for (const e of row.examples) {
      totals.abandoned+=Number(!!e.abandoned);
      totals.reopens+=e.reboots?.length??0;
    }
  }
}
assert.equal(totals.certificates,totals.complete);
console.log(JSON.stringify(totals));

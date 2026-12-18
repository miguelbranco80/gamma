import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {appendFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {checkedLossAnswers,checkedLossDetails,lossAnswerProof} from "../../compiler/bin/model/loss-answer-proof.mjs";
import {lossAnswerLines} from "../../compiler/bin/model/loss-answer-text.mjs";
import {schedules} from "../auto-holdout/supply/schedules.mjs";
import {play} from "../auto-holdout/supply/sqlite.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=readFileSync(new URL("../auto-holdout/supply/app.gamma",import.meta.url),"utf8");

async function run(t,body=source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-loss-detail-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,body);
  const {bindings,digest}=await compile(bin,file);
  const report=await lossAnswerProof(bin,file,{currentInduction:{digest}},dir);
  assert.equal(report.status,"analyzed",report.error);
  const claims=checkedLossDetails(JSON.parse(JSON.stringify(report)),digest,dir);
  if (report.details) {
    assert.equal(report.details.status,"analyzed",report.details.error);
    assert.deepEqual(claims,report.details.rows);
    const {proof}=report.details;
    assert.deepEqual(execFileSync("z3",[join(dir,proof.file)],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  }
  const held=claims.filter(c=>c.proved);
  // The recipient has its own SQLite database. On disconnect it commits
  // before losing the answer. The driver reopens both databases.
  async function history(lose,transfer,extra) {
    const name=lose==="disconnect"?"abandoned claim":"lost acknowledgement";
    const {input,steps}=structuredClone(schedules.find(s=>s.name===name));
    input.args.transfer=transfer;
    const traces=await Array.fromAsync(play(bindings,{...input,...extra},steps.map(s=>s.action),mkdtempSync(join(dir,"try-"))));
    assert.deepEqual(traces.flatMap(s=>s.calls.map(([op])=>op)),["stock","space","move","receipt"]);
    return traces.at(-1).status;
  }
  return {dir,digest,report,claims,held,history};
}

test("the same detail text can name a transfer under a different phase",async t=>{
  const {dir,digest,report,claims,held,history}=await run(t);
  const singles=checkedLossAnswers(report,digest,dir);
  assert.equal(singles.length,13);
  assert.ok(singles.every(r=>!r.excluded));
  assert.equal(claims.length,1);
  assert.deepEqual(held,[{
    operation:"Pool.move",losses:["Pool.move::TimedOut","Pool.move::UncertainCrash"],
    when:{view:"v1",path:["phase"],literal:"stopped"},
    then:{view:"v1",path:["detail"],literal:"stock changed"},
    events:[{event:"Pool.receipt::Refused",excluded:false}],proved:true,
  }]);
  const e={currentExecutions:{program:{digest}},lossAnswers:report};
  assert.ok(lossAnswerLines(e,digest).some(line=>line.includes(
    'if v1.phase finishes as "stopped", detail must be "stock changed". The finishing step must handle Pool.receipt::Refused.')));
  assert.deepEqual(lossAnswerLines({...e,currentInduction:{status:"contradicted"}},digest),[]);
  for (const loss of ["timeout","disconnect"]) {
    assert.deepEqual(await history(loss,"cancelled",{stale:true}),{phase:"stopped",units:0,detail:"stock changed"});
    // Every reason also fits a real result after losing the reply.
    const reasons=singles.filter(r=>r.selector.path[0]==="detail");
    assert.equal(reasons.length,9);
    for (const {selector:{literal}} of reasons) assert.deepEqual(await history(loss,literal,{corrupt:{units:42}}),
      {phase:"review",units:48,detail:literal});
  }
});

test("changing one reason changes the proof, a second possible route defeats it",async t=>{
  const x=await run(t,source.replace('receipt::Refused => enter Stopped("stock changed")',
    'receipt::Refused => enter Stopped("cancelled")'));
  assert.deepEqual(x.held.map(r=>r.then.literal),["cancelled"]);
  assert.equal((await x.history("disconnect","k",{stale:true})).detail,"cancelled");
  const y=await run(t,source.replace("receipt::{Pending | TimedOut} => enter Delayed(move)",
    'receipt::Pending => enter Stopped("expired")\n    on Pool.receipt::TimedOut => enter Delayed(move)'));
  assert.equal(y.claims.length,2);
  assert.deepEqual(y.held,[]);
  assert.equal((await y.history("timeout","k",{late:true})).detail,"expired");
  assert.equal((await y.history("timeout","k",{stale:true})).detail,"stock changed");
});

test("another terminal can show the same phase explicitly or through an arbitrary string",async t=>{
  for (const [alias,transfer,detail] of [['"stopped"',"cancelled","cancelled"],["m.transfer","stopped","stopped"]]) {
    const x=await run(t,source.replace('phase: "review"', "phase: "+alias));
    assert.equal(x.claims.length,1);
    assert.deepEqual(x.held,[]);
    assert.deepEqual(await x.history("disconnect",transfer,{corrupt:{units:42}}),{phase:"stopped",units:48,detail});
  }
  const opaque=await run(t,source.replace("detail: reason","detail: reason + \".\""));
  assert.deepEqual(opaque.held,[]);
});

test("bind both fields and all solver answers to the original induction",async t=>{
  const {report,digest,dir}=await run(t);
  const check=(x=report,d=digest)=>checkedLossDetails(x,d,dir);
  assert.deepEqual(check(report,"changed"),[]);
  for (const edit of [
    x=>x.details.rows[0].when.path.push("other"),x=>x.details.rows[0].then.literal="changed",
    x=>x.details.rows[0].proved=!x.details.rows[0].proved,x=>x.details.proof.expected.pop(),
    x=>x.proof.expected.pop(),x=>x.details.proof.file="../other",x=>x.rows.shift(),
    x=>x.details.rows[0].events.pop(),x=>x.details.rows[0].events[0].event="different",
  ]) {
    const x=structuredClone(report);
    edit(x);
    assert.deepEqual(check(x),[]);
  }
  const file=join(dir,report.proof.file),original=readFileSync(file);
  appendFileSync(file,"; tampered");
  assert.deepEqual(check(),[]);
  writeFileSync(file,original);
  assert.equal(check().length,1);
  appendFileSync(join(dir,report.details.proof.file),"; tampered");
  assert.deepEqual(check(),[]);
  assert.equal(checkedLossAnswers(report,digest,dir).length,13);
});

test("the reason can survive a change in which input actually finished the job",async t=>{
  const body=source.replace("receipt::{Pending | TimedOut} => enter Delayed(move)",
    'receipt::Pending => enter Stopped("stock changed")\n    on Pool.receipt::TimedOut => enter Delayed(move)');
  const pending=await run(t,body);
  const [claim]=pending.held;
  assert.equal(claim.then.literal,"stock changed");
  assert.deepEqual(new Set(claim.events.filter(e=>!e.excluded).map(e=>e.event)),
    new Set(["Pool.receipt::Refused","Pool.receipt::Pending"]));
  assert.equal((await pending.history("timeout","k",{late:true})).detail,"stock changed");

  const impossible=await run(t,body.replace('receipt::Pending => enter Stopped("stock changed")',
    'receipt::Pending => if move.units < 0 { enter Stopped("stock changed") } else { enter Delayed(move) }'));
  const [checked]=impossible.held;
  assert.deepEqual(checked.events.find(e=>e.event==="Pool.receipt::Pending"),
    {event:"Pool.receipt::Pending",excluded:true});
  assert.equal(checked.events.find(e=>e.event==="Pool.receipt::Refused").excluded,false);
});

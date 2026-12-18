// Derive expectations from the actual accepted local answer. The bank
// reference and the ledger entry have the same type and different jobs.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {checkLocalExample,checkedLocalReads,localHighlights,localReadLines,replyLocalReads} from "../../compiler/bin/model/reply-local-reads.mjs";
import {localReadRule} from "../../compiler/bin/model/reply-local-proof.mjs";
import {replyTaskReads} from "../../compiler/bin/model/reply-task-reads.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const some=value=>({tag:"Some",value});

async function inspect(t,name,edit=s=>s) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-delivered-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pub=name==="publish", root=resolve(import.meta.dirname,pub?"../exp5-publish":"../exp4-payments");
  const file=join(dir,"task.gamma"), peer=join(dir,"writer.gamma");
  const source=readFileSync(join(root,name+".gamma"),"utf8");
  writeFileSync(file,edit(source));
  copyFileSync(join(root,pub?"indexer.gamma":"writer.gamma"),peer);
  copyFileSync(join(root,"protocol.gamma"),join(dir,"protocol.gamma"));
  const plan=inductionPlan(gamma,file,undefined,{views:true}),{digest}=plan;
  const {projection}=JSON.parse(execFileSync(gamma,["verify",file,"--automatic","--json"],{maxBuffer:16<<20}));
  const p=await enforcedProgram(gamma,file);
  const report=JSON.parse(JSON.stringify(await replyLocalReads(gamma,file,digest,projection,dir,peer)));
  assert.equal(report.status,"analyzed",report.error);
  const [row]=report.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(checkedLocalReads(report,digest,report.writer.digest).length,pub?2:5);
  assert.deepEqual(checkedLocalReads(report,digest,"other"),[]);
  const path=join(dir,row.proof.file);
  assert.equal(hash(readFileSync(path)),row.proof.digest);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),
    pub?["sat","sat","unsat"]:["sat","unsat"]);
  const measure=(e={})=>countReplies(plan,p,{...e,replyLocalReads:report});
  return {dir,file,peer,plan,p,projection,digest,report,row,measure,lines:localReadLines(report,digest)};
}

for (const name of ["payout","payout-v2"]) test(name+" · the accepted posting and entry have distinct destinations",async t=>{
  const {digest,report,row,lines,measure}=await inspect(t,name);
  assert.equal(lines.length,1);
  const [ticket]=localHighlights(report,digest);
  assert.equal(ticket.length,1);
  assert.match(ticket[0],/v2.receipt shows input.posting, v2.entry shows input.entry/);
  assert.doesNotMatch(ticket[0],/both show/);
  assert.match(lines[0],/v2.receipt = Some\(input.posting\), v2.entry = Some\(input.entry\)/);
  assert.deepEqual(row.claim.cells[0].values.map(v=>[v.tail,v.value.key]),
    [[".entry","input.entry"],[".operation","input.operation"],[".posting","input.posting"]]);
  assert.equal(measure().totals.local,5);
  assert.equal(measure().writer,report.writer.digest);
  assert.equal(row.examples.length,6);
  for (const e of row.examples) {
    const answer=e.input.event.payload;
    assert.equal(e.case,0);
    assert.equal(answer.posting,e.subject.posting);
    assert.equal(answer.operation,e.instance);
    assert.deepEqual(e.state.value,{tag:"Paid",value:answer});
    assert.deepEqual(e.views.v1,{status:"Paid",receipt:some(answer.posting)});
    assert.deepEqual(e.views.v2,{...e.views.v1,entry:some(answer.entry)});
  }
  const changed=row.examples.find(x=>x.change?.kind==="reply");
  changed.views.v2.entry=some("different");
  assert.throws(()=>checkLocalExample(row.claim,report.writer.digest,changed),/Different public v2.entry/);
  assert.deepEqual(localReadLines(report,digest),[]);
  assert.equal(measure().totals.local,0);
});

test("the same terminal tag and full field count can describe the wrong ledger entry",async t=>{
  const f=await inspect(t,"payout-v2",s=>s.replace("entry: Some(r.entry)","entry: Some(r.posting)"));
  assert.equal(f.measure().totals.local,5);
  assert.match(f.lines[0],/v2.entry = Some\(input.posting\)/);
  const hidden=f.row.examples.filter(e=>e.change?.kind==="hidden");
  assert.deepEqual(hidden.map(e=>e.slot),[0,1]);
  for (const e of hidden) {
    const original=f.row.examples[e.slot];
    assert.deepEqual(e.change.payload.map(x=>x.path),[["entry"]]);
    assert.deepEqual(e.state.value.value,{...original.state.value.value,entry:e.input.event.payload.entry});
    assert.notEqual(e.input.event.payload.entry,original.input.event.payload.entry);
    assert.deepEqual(e.views,original.views);
    assert.deepEqual(e.subject,original.subject);
  }
  const proof=join(f.dir,"review");
  const stdout=execFileSync(gamma,["review",f.file,"--brief","--out",proof],{encoding:"utf8"});
  assert.match(stdout,/^ANALYZED/);
  assert.match(stdout,/v2.receipt and v2.entry both show input.posting\.\n  SQLite · Changing only input.entry changed the stored result\. All public views stayed the same\./);
  const loaded=JSON.parse(readFileSync(join(proof,"report.json"),"utf8"));
  assert.equal(loaded.evidence.replyCoverage.totals.open,0);
  assert.match(brief(loaded),/both show input.posting/);
  const busy=structuredClone(loaded);
  busy.evidence.currentEvaluations={status:"incomplete",summary:"Incomplete rule analysis."};
  const note=brief(busy);
  assert.match(note,/Incomplete rule analysis/);
  assert.match(note,/both show input.posting\.\n  SQLite · Changing only input.entry changed the stored result/);
  assert.ok(note.split("\n").length<=11);
  loaded.evidence.replyLocalReads.rows[0].examples.pop();
  assert.doesNotMatch(brief(loaded),/both show|stored result/);
  for (const e of f.row.examples) {
    assert.equal(e.views.v2.entry.value,e.input.event.payload.posting);
    assert.notEqual(e.views.v2.entry.value,e.input.event.payload.entry);
  }
});

test("the two publication outcomes share the revision and disagree on the label",async t=>{
  const {row,lines,measure}=await inspect(t,"publish");
  assert.equal(measure().totals.local,2);
  assert.equal(row.examples.length,8);
  assert.equal(lines.length,2);
  assert.match(lines[0],/if not input.accepted → Conflict .*v1.revision = Some\(input.revision\)/);
  assert.match(lines[1],/if input.accepted → Published .*v1.revision = Some\(input.revision\)/);
  for (const e of row.examples) {
    const {accepted,revision,change,previous}=e.input.event.payload;
    assert.deepEqual(change,e.subject);
    assert.equal(accepted,change.base===previous);
    const status=accepted?"Published":"Conflict";
    assert.equal(row.claim.cells[e.case].tag,status);
    assert.deepEqual(e.views.v1,{status,revision:some(revision)});
  }
});

test("a missing constructor, wrong active slot, or incomplete condition cannot stand in for the result",async t=>{
  const f=await inspect(t,"publish"), {plan,p,projection,row}=f;
  const certify=(b=plan,c=projection,proposal)=>localReadRule(b,p,c,row,proposal);
  const exit=b=>b.handlers.find(h=>h.event===row.event).routes[0];
  for (const change of [
    b=>delete exit(b).updates["saved.#is_Missing"],
    b=>delete exit(b).updates["saved.#as_Published"],
    b=>exit(b).updates["saved.#is_Conflict"]="false",
    b=>exit(b).views.fields["v1.revision.#Some"]="0",
    b=>exit(b).views.fields["v1.revision.#isSome"]="false",
    b=>exit(b).sends.push({operation:"other"}),
    b=>b.viewCopies.pop()
  ]) {
    const bad=structuredClone(plan);
    change(bad);
    assert.throws(()=>certify(bad));
  }
  const mismatch=structuredClone(projection);
  delete mismatch.views["v1.status"].Returned.Cancelled;
  assert.throws(()=>certify(plan,mismatch),/Missing or changed/);
  const cells=structuredClone(row.claim.cells);
  assert.throws(()=>certify(plan,projection,cells.slice(1)),/Missing local/);
  cells[0].values[0].value.key="input.previous";
  assert.throws(()=>certify(plan,projection,cells),/conflicting/);
  // The service guard forces equality here on conflicts. The automatic
  // claim holds even without that guard and cannot assume it.
  const stray=structuredClone(row.claim.cells);
  delete stray[0].condition;
  assert.throws(()=>certify(plan,projection,stray),/conflicting/);
});

test("even independently valid caller claims cannot be joined across Writer versions",async t=>{
  const {file,peer,digest,projection,measure}=await inspect(t,"payout");
  const text=readFileSync(peer,"utf8");
  writeFileSync(peer,text.replaceAll("timeout: 5s","timeout: 6s"));
  const remote=await replyTaskReads(gamma,file,digest,projection,undefined,peer);
  assert.equal(remote.status,"analyzed",remote.error);
  assert.throws(()=>measure({replyTaskReads:remote}),/Different Writer builds/);
});

// An inconclusive lookup, a definitive refusal and a second save are
// different public behaviors. Exercise the actual SQLite handoffs.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { edits } from "../auto-holdout/pocket/edits.mjs";
import { afterRead,lossTrial } from "../../compiler/bin/model/after-read.mjs";
import { afterReadShort } from "../../compiler/bin/model/after-read-text.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const original = readFileSync(join(import.meta.dirname,"../auto-holdout/pocket/pocket-copy.gamma"),"utf8");
const version = id=>edits(original).find(v=>hash(v.source).startsWith(id)).source;

function scratch(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-missing-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  return {dir,file};
}

async function exercise(t,source) {
  const {dir,file} = scratch(t,source);
  const p = await enforcedProgram(bin,file);
  const start = [{atMs:0,init:{photo:"sunrise",request:"album-4",compact:true}},
    {atMs:11,event:{kind:"Album.inspect::Image",attemptId:1,claimGen:1,
      payload:{width:4032,height:3024,sideways:true,transparent:true}}}];
  const seeds = {groups:new Map([[0,[start]]]),gaps:[]};
  const receipts = await receiptPaths(bin,file,p.info.digest,seeds);
  assert.equal(receipts.status,"sampled",receipts.error??receipts.gaps.join(" "));
  const e = {currentExecutions:{program:p.info},receiptPaths:receipts};
  const result = await afterRead(bin,file,e);
  assert.equal(result.status,"sampled",result.error);
  assert.deepEqual(result.gaps,[]);
  return {dir,file,p,e,result};
}

test("the same owner tap can get a late file after a real reopen or a timeout",async t=>{
  const {result:r,e,file} = await exercise(t,original);
  assert.equal(r.rows.length,6);
  for (const loss of ["UncertainCrash","TimedOut"]) {
    const rows = r.rows.filter(x=>x.loss===loss);
    assert.equal(rows.length,3);
    for (const row of rows) {
      const crash = loss==="UncertainCrash";
      assert.deepEqual(row.write.payload,{request:"album-4",recipe:{source:"sunrise",width:480,height:640,format:"png"}});
      assert.equal(row.write.atMs,11);
      assert.deepEqual(row.reboots,crash ? [{kind:"Album.save",attemptId:2,atMs:11,boot:1}] : []);
      assert.equal(row.read.boot,crash ? 2 : 1);
      assert.equal(row.read.atMs,crash ? 11 : 30011);
      assert.equal(row.read.attemptId,3);
      assert.deepEqual(row.read.payload,{request:"album-4"});
      assert.equal(row.afterLoss.views.v1.tag,"Checking");
      if (row.answer==="Rejected") {
        assert.equal(row.afterRead.terminal,true);
        assert.deepEqual(row.afterRead.views.v1,{tag:"Failed"});
        assert.equal(row.follow,undefined);
        continue;
      }
      assert.ok(["TimedOut","Missing"].includes(row.answer));
      assert.deepEqual(row.afterRead.views.v1,{tag:"Unconfirmed"});
      assert.equal(row.afterRead.terminal,false);
      assert.equal(row.next.event.kind,"CheckAgain");
      assert.equal(row.next.atMs,row.read.atMs+(row.answer==="TimedOut" ? 5000 : 0));
      assert.equal(row.follow.kind,"Album.find");
      assert.equal(row.follow.attemptId,4);
      assert.equal(row.follow.boot,row.read.boot);
      assert.deepEqual(row.follow.payload,{request:"album-4"});
      assert.equal(row.afterNext.views.v1.tag,"Checking");
      const receipt = row.trace.at(-1).event;
      assert.equal(receipt.kind,"Album.find::Found");
      assert.equal(receipt.attemptId,4);
      assert.deepEqual(row.later.answer.views.v1,{tag:"Ready",value:{file:receipt.payload,recipe:row.write.payload.recipe}});
    }
  }
  assert.match(afterReadShort(r)[0],/^SQLite example · /);
  assert.match(afterReadShort(r).join("\n"),/Missing or TimedOut → CheckAgain → Album.find → Found → Ready/);
  e.currentExecutions.program={...e.currentExecutions.program,digest:"wrong"};
  assert.equal(await afterRead(bin,file,e),undefined);
});

test("a definitive rejection on Missing is visible even with a caller wait on TimedOut",t=>{
  const {dir,file} = scratch(t,version("8495ff"));
  const result = invoke(dir,bin,["review",file,"--out","check","--brief"]);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Rejected or Missing → Failed \(final\). TimedOut → Unconfirmed/);
  const r = JSON.parse(readFileSync(join(dir,"check/report.json"))).evidence.afterRead;
  const stopped = r.rows.filter(x=>x.answer==="Missing");
  assert.equal(stopped.length,2);
  assert(stopped.every(x=>x.afterRead.terminal && x.next===undefined && x.afterRead.views.v1.tag==="Failed"));
});

test("a different lookup argument cannot borrow the old file and a second save is a second handoff",async t=>{
  const {result:key} = await exercise(t,version("6c6c6f"));
  const missing = key.rows.find(x=>x.answer==="Missing");
  assert.deepEqual(missing.follow.payload,{request:"sunrise"});
  assert.equal(missing.later,undefined);
  assert.match(afterReadShort(key).join("\n"),/CheckAgain → Album.find with different arguments/);
  const {result:again} = await exercise(t,version("163b70"));
  const [second] = again.rows.filter(x=>x.instead);
  assert.equal(second.loss,"UncertainCrash");
  assert.equal(second.instead.boot,2);
  assert.equal(second.instead.kind,"Album.save");
  assert.notEqual(second.instead.attemptId,second.write.attemptId);
  assert.deepEqual(second.write.payload,second.instead.payload);
  assert.match(afterReadShort(again)[0],/After reopening .* Album.save reached the adapter a second time/);
});

test("the owner can stop watching or leave the lookup to an alarm in different policies",async t=>{
  const {result:stop} = await exercise(t,version("a16893"));
  const cancelled = stop.rows.find(x=>x.answer==="Missing" && x.next.event.kind==="Cancel");
  assert.equal(cancelled.afterNext.views.v1.tag,"StoppedWatching");
  assert.equal(cancelled.follow,undefined);
  const {result:poll} = await exercise(t,version("5541ca"));
  const automatic = poll.rows.find(x=>x.answer==="Missing" && x.next.event.timerId);
  assert.equal(automatic.next.atMs-automatic.read.atMs,60000);
  assert.equal(automatic.next.event.kind,"Poll");
  assert.equal(automatic.later.answer.views.v1.tag,"Ready");
  assert.match(afterReadShort(poll).join("\n"),/Poll after 60s → Album.find/);
});

test("a host that rewrites the second read cannot confirm a matching question",async t=>{
  const {dir,file,p,e} = await exercise(t,original);
  const seed = e.receiptPaths.samples[0], fresh = await program(bin,file,p), m = fresh.machine;
  fresh.machine = {...m,step(state,event,...args) {
    const r = m.step(state,event,...args);
    if (event.kind!=="CheckAgain") return r;
    return {...r,outboxCmds:r.outboxCmds.map(c=>({...c,payload:{request:"wrong"}}))};
  }};
  await assert.rejects(lossTrial(p,fresh,dir,seed,"TimedOut",{tag:"Missing",index:0,gaps:new Set(),menu:{}}),RequestMismatch);
});

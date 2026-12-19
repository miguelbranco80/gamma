import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { symlinkSync } from "node:fs";
import { test } from "node:test";
import { fixture,gamma } from "./choice-cases.mjs";
import { counts,rack,sound } from "./core-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments");
const worker = join(app,"writer.gamma"),peer = join(app,"payout-v2.gamma");
function run(file,args=[],status=0,command=gamma,env=process.env) {
  const r = spawnSync(command,["verify",file,"--core","--json",...args],{
    env,encoding:"utf8",maxBuffer:4<<20,timeout:60000
  });
  assert.equal(r.status,status,r.stderr+" "+r.stdout?.slice(-600));
  return JSON.parse(r.stdout);
}

test("the public profile proves the ceiling and independently reaches a fifth request",()=>{
  const dir = join(import.meta.dirname,"../exp2-payout");
  const r = run(join(dir,"payout.gamma"),["--policy",join(dir,"payout.policy"),"--require","Inv_payment_limit",
    "--require","Reach_fifth_payment_request","--fixed-window","Bank.bank_payout=6d"]);
  assert.equal(r.status,"met");
  const [u] = r.subjects;
  assert.equal(u.questions.filter(q=>q.kind==="invariant" && q.status==="proved").length,12);
  assert.equal(u.questions.filter(q=>q.kind==="witness" && q.status==="reached").length,5);
  assert.equal(u.questions.filter(q=>q.kind==="enforce" && q.status==="proved").length,6);
  assert.ok(u.questions.some(q=>q.status==="conditional" && q.text));
  const fifth = u.questions.find(q=>q.label==="fifth_payment_request");
  const observed = u.traces[fifth.executions[0].trace];
  assert.equal(observed.counts["Bank.bank_payout"],5);
  assert.ok(observed.reopened);
  assert.ok(r.required.includes("issue/Bank.bank_payout/window"));
});

test("peer reports cover the worker and caller under different IDs",()=>{
  const args = ["--peer",peer,"--require","batch/cursor","--require","caller/Ledger.record/own_receipt",
    "--require","batch/reply","--require","peer/copy/Ledger.record/return"];
  const r = run(worker,args);
  assert.equal(r.status,"met");
  const [w,c] = r.subjects;
  assert.equal(w.peer,c.program);
  assert.equal(c.peer,w.program);
  assert.equal(w.traces[0].published,2);
  assert.equal(w.traces[0].waiting,0);
  assert.equal(w.questions.find(q=>q.id === "exit/Watching").status,"reached");
  assert.equal(c.questions.find(q=>q.id === "exit/Recording").status,"reached");
  assert.equal(run(worker,["--require","batch/reply"],1).status,"unverified");
  assert.equal(run(worker,[...args,"--require","Live_find_receipt"],1).status,"unverified");
});

test("a missing solver retains every site, without promoting old results",t=>{
  const {dir} = fixture(t,"");
  symlinkSync(process.execPath,join(dir,"node"));
  const binary = join(import.meta.dirname,"../../compiler/target/release/gamma");
  const r = run(worker,["--peer",peer],1,binary,{...process.env,PATH:dir});
  assert.equal(r.status,"unverified");
  assert.match(r.failures[0].reason,/z3/);
  assert.equal(r.subjects.length,2);
  const [w] = r.subjects;
  assert.equal(w.sites,52);
  assert.equal(w.questions.filter(q=>q.kind==="evaluation").length,52);
  for (const u of r.subjects) assert.ok(u.questions.every(q=>q.status==="open" && q.reason));
});

test("reject incompatible profile options, unsupported claims and bad windows",t=>{
  const {file} = fixture(t,rack(counts[1],...sound[0]));
  for (const flag of ["--automatic","--outcomes","--core","--require"])
    assert.equal(run(file,[flag],2).status,"unverified");
  assert.equal(run(file,["--require","Outcome_Foo"],1).status,"unverified");
  assert.equal(run(file,["--fixed-window","nonsense"],1).status,"unverified");
  assert.equal(run(file,["--fixed-window","Other.send=3s"],1).status,"unverified");
});

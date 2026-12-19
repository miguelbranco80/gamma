import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { countRequirement,review } from "../../compiler/bin/core/review.mjs";
import { attach } from "../../compiler/bin/core/evidence.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { counts,rack,broken,sound,kiln } from "./core-cases.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

test("requirements need an executable start, a covered question and its own result",async t=>{
  const required = ["calculations"];
  const {file,dir} = fixture(t,rack(counts[1],...sound[2]));
  const out = join(dir,"proof");
  const r = await review(gamma,file,{required,out});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const disk = JSON.parse(readFileSync(join(out,"report.json")));
  const [u] = disk.subjects;
  assert.equal(u.compiled,u.program);
  for (const proof of [...Object.values(u.proofs),...Object.values(u.correspondence).map(c=>c.proof).filter(Boolean)]) {
    const input = readFileSync(join(out,proof.file),"utf8");
    assert.equal(hash(input),proof.digest);
    const z = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
    assert.equal(z.status,0,z.stdout);
    assert.deepEqual(z.stdout.trim().split(/\s+/),proof.expected);
  }
  for (const row of u.traces) assert.equal(hash(readFileSync(join(out,row.file))),row.digest);
  assert.equal((await review(gamma,file,{out})).status,"unverified");
  assert.equal((await review(gamma,file,{required:["unknown"]})).status,"unverified");
  const empty = fixture(t,rack("self > 1 && self <= 1",...sound[0]));
  const e = await review(gamma,empty.file,{required});
  assert.equal(e.status,"unverified");
  assert.equal(e.subjects[0].questions.find(q=>q.id==="launch").status,"excluded");
  assert.equal(e.failures[0].id,"start");
});

test("confirmed calculation failures block inspection, clock assumptions block unconditional gates",async t=>{
  const {file} = fixture(t,rack(counts[2],...broken[1]));
  const r = await review(gamma,file);
  assert.equal(r.status,"unverified");
  const row = r.subjects[0].questions.find(q=>q.event === "Show");
  assert.equal(row.symbolic,"possible");
  assert.equal(row.status,"refuted");
  assert.equal(row.executions[0].error.name,"ArithmeticError");
  const safe = fixture(t,kiln(1,"6",false));
  const c = await review(gamma,safe.file,{required:["calculations"]});
  assert.equal(c.status,"unverified");
  assert.ok(c.failures.some(f=>f.reason === "conditional"));
  const time = c.subjects[0].questions.find(q=>q.expression === "timer");
  assert.equal(time.marginMs,31*86400000);
  assert.equal((await review(gamma,safe.file,{required:["Live_finish"]})).status,"unverified");
});

test("evidence cannot overwrite a conflicting proof",()=>{
  for (const [status,quantifier] of [["excluded","some"],["proved","every"]]) {
    const row = {status,quantifier};
    attach(row,{trace:3,stage:"publication"});
    assert.equal(row.symbolic,status);
    assert.equal(row.status,"conflict");
    assert.equal(row.executions[0].trace,3);
  }
});

test("a command maximum alone cannot satisfy a worker call or reply question",()=>{
  const q = {kind:"send",operation:"Box.reserve",status:"bounded",limit:3,observed:{trace:0,count:3},
    worker:{calls:{trace:1,count:2},settlements:{trace:2,count:3}}};
  const proof = {operation:q.operation,subject:1,mode:"write",limit:3,calls:"hand",settlements:"reply"};
  const histories = [1,2].map(trace=>({subject:1,trace,records:[1,2,3].map(attemptId=>({
    attemptId,operation:q.operation,mode:"write",calls:1,settlements:Number(trace === 2),
    theorems:["observed","counted"]
  }))}));
  const kernel = {workers:[proof],outbox:{histories},
    theorems:["observed","counted","hand","reply"].map(name=>({name}))};
  const check = field=>countRequirement(q,field,3,kernel,1);
  assert.equal(check("peak"),undefined);
  assert.equal(check("settlements"),undefined);
  assert.match(check("calls"),/No matching/);
  assert.match(countRequirement(q,"settlements",3,undefined,1),/Requires --lean/);
  assert.match(countRequirement(q,"settlements",3,kernel,0),/Missing audited/);
  q.worker.calls.count++;
  assert.equal(check("calls"),undefined);
  for (const change of [
    h=>h.records.pop(), h=>h.records[1].attemptId=3, h=>h.records[2].settlements=0,
    h=>h.trace=1, h=>h.subject=0, h=>h.records[2].operation="Other.send",
    h=>h.records[1].theorems=["observed","unknown"], h=>h.records[0].mode="read"
  ]) {
    const h = structuredClone(histories[1]);
    change(h);
    kernel.outbox.histories = [histories[0],h];
    assert.match(check("settlements"),/Missing audited request histories/);
  }
  kernel.outbox.histories = histories;
  proof.mode = "read";
  for (const h of histories) for (const r of h.records) r.mode = "read";
  assert.match(check("calls"),/read again/);
  assert.equal(check("settlements"),undefined);
  kernel.theorems.pop();
  assert.match(check("settlements"),/Missing audited/);
  q.kind = "post";
  assert.match(check("settlements"),/Local tickets/);
});

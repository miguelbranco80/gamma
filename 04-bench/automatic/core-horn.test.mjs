import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../../compiler/bin/model/load.mjs";
import { structural,prepare } from "../../compiler/bin/core/analysis.mjs";
import { qualify } from "../../compiler/bin/core/load.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { certifyPredicates } from "../../compiler/bin/core/strengthen.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const transfer = `module Balance
version 1
type Amount = Nat where self <= 37
type Split { free: Amount, held: Amount }
event { Shift Close }
states v1 { Open(Split) terminal Done(Amount) }
machine Balance(initial: Amount) {
  init() => enter Open(Split { free: initial, held: 0 })
  state Open(s) {
    on Shift => if s.free > 0 {
      stay Open(Split { free: s.free - 1, held: s.held + 1 })
    } else { stay Open(s) }
    on Close => enter Done(s.free + s.held)
  }
}`;
const required = ["calculations"];

test("arbitrarily many transfers preserve a sum without a written invariant",async t=>{
  const {dir,file} = fixture(t,transfer);
  const out = join(dir,"proof");
  const result = await review(gamma,file,{required,out});
  const [u] = result.subjects;
  assert.equal(result.status,"met",JSON.stringify(result.failures));
  assert.ok(u.discovery.accepted);
  const changed = u.discovery.changes.map(c=>u.questions.find(q=>q.id === c.id));
  assert.ok(changed.some(q=>q.event === "Shift"));
  assert.ok(changed.some(q=>q.event === "Close"));
  const [attempt] = u.discovery.attempts;
  const script = readFileSync(join(out,attempt.file),"utf8");
  assert.equal(hash(script),attempt.digest);
  assert.equal(attempt.answer,"sat");
  assert.match(execFileSync("z3",["-in"],{input:script,encoding:"utf8"}),/^sat\s*$/);
  assert.equal(u.proofs["stronger-induction"].expected.length,u.transitions);
  assert.deepEqual(u.proofs["stronger-obligations"].obligations,u.proofs.obligations.obligations);
  for (const proof of Object.values(u.proofs)) {
    const input = readFileSync(join(out,proof.file),"utf8");
    assert.equal(hash(input),proof.digest);
    assert.deepEqual(execFileSync("z3",["-in"],{input,encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  }
});

test("neither a broken launch nor a broken update can earn the stronger result",async t=>{
  for (const code of [transfer.replace("held: 0","held: 1"),transfer.replace("s.held + 1","s.held + 2")]) {
    const result = await review(gamma,fixture(t,code).file,{required});
    const [u] = result.subjects;
    assert.equal(result.status,"unverified");
    assert.equal(u.discovery.accepted,false);
    const last = u.questions.find(q=>q.event === "Close");
    assert.equal(last.symbolic,"possible");
    assert.equal(last.status,"refuted");
    const {trace,error} = last.executions[0];
    assert.equal(error.name,"RefinementError");
    assert.ok(u.traces[trace].reopened);
    assert.equal(u.traces[trace].state,"Open");
    assert.equal(u.traces[trace].events.at(-1),"Close");
  }
});

test("a plausible predicate must survive entry and every edge separately",t=>{
  const {file} = fixture(t,transfer);
  const u = structural(gamma,file);
  prepare(u);
  qualify(u.input);
  const {model} = prove(u.input.graph,u.observer);
  const tryFact = term=>certifyPredicates(model,u.observer,
    [{name:"False prediction",predicates:new Map([["Open",term]])}]);
  assert.throws(()=>tryFact("false"),/Uncertified induction at entry/);
  assert.throws(()=>tryFact(["=",{field:"saved.held"},"0"]),/Uncertified induction at preserve/);
  assert.doesNotThrow(()=>tryFact(["<=",["+",{field:"saved.held"},{field:"saved.free"}],"37"]));
});

test("the same search helps a library, a clock, a lending desk and a wildlife crossing",async()=>{
  for (const [file,n] of [["../exp6-first-use/library/main.gamma",5],["scales.gamma",1],
    ["headsets/desk.gamma",3],["../wildlife/crossing.gamma",1]]) {
    const result = await review(gamma,join(import.meta.dirname,file));
    const [u] = result.subjects;
    assert.ok(u.discovery?.accepted,JSON.stringify(u.discovery ?? result.failures));
    assert.ok(u.discovery.changes.length >= n,file);
    for (const {id,to} of u.discovery.changes) {
      assert.equal(to,"proved");
      assert.equal(u.questions.find(q=>q.id === id).kind,file.includes("wildlife") ? "before" : "evaluation");
    }
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { generationInstance } from "../../compiler/bin/core/generations.mjs";
import { wakeInstance } from "../../compiler/bin/core/wake-law.mjs";
import { audited,checkKernel,generationLaws,requestLaws,wakeLaws,workerClaims } from "../../compiler/bin/core/kernel.mjs";

// Equal subjects, different routes. Both are in one batch. An aborted
// transaction precedes the first successful answer.
const sample = `
namespace Sample
open Gamma Gamma.Queue
abbrev Q := Store Nat Nat Nat
def a : Ticket Nat Nat := ⟨10, 7⟩
def b : Ticket Nat Nat := ⟨11, 7⟩
def paid : Answer Nat Nat Nat := ⟨a, 8, 10, 8⟩
abbrev allowed : Rule Nat Nat Nat := fun t r => t.subject = 7 ∧ r = 8
abbrev R := Step 2 allowed
def first : Q := ⟨[a], [a], [], []⟩
def both : Q := ⟨[a,b], [a,b], [], []⟩
def work : Q := ⟨[a,b], [a,b], [a,b], []⟩
def left : Q := ⟨[a,b], [b], [b], [paid]⟩

theorem observed : Path (Atomic R) initial left := by
  have h1 : R initial first := .enqueue _ a (by decide)
  have h2 : R first both := .enqueue _ b (by decide)
  have h3 : R both work := .flush _ 2 rfl (by decide)
  have h4 : R work left := .publish _ paid [b] rfl (by decide) rfl rfl
  have prior : Path R initial work := .push (.push (.push (.empty _) h1) h2) h3
  have start : Path (Atomic R) initial work := .push (.empty _) (.commit prior)
  exact .push (.push start (.rollback work)) (.commit (.push (.empty _) h4))

theorem separate : (left.published.map Answer.resumed ++ left.waiting.map Ticket.route).Nodup :=
  once observed

end Sample
#print axioms Sample.observed
#print axioms Sample.separate
`;
const names = ["Sample.observed","Sample.separate"];
const prove = source=>checkKernel([{source,names}]);

test("the unbounded queue and transaction laws hold with only the audited dependencies",()=>{
  const {theorems} = prove(sample);
  assert.deepEqual(theorems.map(t=>t.name),["Gamma.flatten","Gamma.invariant","Gamma.Queue.history",
    "Gamma.Queue.once","Gamma.Queue.stable","Gamma.Count.bound",...names]);
  assert.deepEqual(theorems.slice(0,2).map(t=>t.axioms),[[],[]]);
  assert.throws(()=>audited("'Other' does not depend on any axioms",["Expected"]),/Expected Lean audit/);
  assert.throws(()=>audited("'Claim' depends on axioms: [unproved]",["Claim"]),/dependencies/);
  assert.throws(()=>audited("",names),/Incomplete/);
});

test("a duplicated route, wrong resume, changed value, rejected evidence and retained head each fail",()=>{
  for (const [old,next] of [
    ["⟨11, 7⟩","⟨10, 7⟩"],
    ["8, 10, 8","8, 11, 8"],
    ["8, 10, 8","8, 10, 9"],
    ["r = 8","r = 9"],
    ["[b], [b], [paid]","[b], [a], [paid]"]
  ]) {
    assert.equal(sample.split(old).length,2);
    assert.throws(()=>prove(sample.replace(old,next)),/Lean rejected the evidence\. error:/);
  }
});

test("the finite prefix covers every real choice including when a hidden row moves into view",()=>{
  const {theorems} = checkKernel([requestLaws]);
  const proved = theorems.slice(-4);
  assert.deepEqual(proved.map(t=>t.name),requestLaws.names);
  assert.deepEqual(proved.slice(0,2).map(t=>t.axioms),[[],[]]);
  for (const [before,after] of [
    ["if i < w then cell i else unknown","if i ≤ w then cell i else unknown"],
    ["if i ≤ j then read w cell u (j+1)","if i < j then read w cell u (j+1)"],
    ["if j = xs.length then x else cell j","if j = 0 then x else cell j"],
    ["flag → good ∧ P x","flag → good"]
  ]) {
    const source = requestLaws.source.replace(before,after);
    assert.notEqual(source,requestLaws.source);
    assert.throws(()=>checkKernel([{...requestLaws,source}]),/Lean rejected the evidence/);
  }
});

test("an arbitrary number of resets excludes earlier answers and preserves worker accounting",()=>{
  const laws = checkKernel([workerClaims,generationLaws]).theorems.slice(-5);
  assert.deepEqual(laws,generationLaws.names.map(name=>({name,axioms:[]})));
  for (const [before,after] of [
    [".active (g+1) false",".active g false"],
    ["(.retired g (some g))","(.retired g (some (g-1)))"],
    ["readOnly = true → Move readOnly","readOnly = false → Move readOnly"],
    ["(.active g false) (.active g true)","(.active g true) (.active g true)"],
    [".active _ true :: tail => calls tail + 1",".active _ true :: tail => calls tail"]
  ]) {
    const source = generationLaws.source.replace(before,after);
    assert.notEqual(source,generationLaws.source);
    assert.throws(()=>checkKernel([workerClaims,{...generationLaws,source}]),/Lean rejected the evidence/);
  }
});

test("the proof of a reclaimed read depends on both generations and the reopened row",()=>{
  const observation = {mode:"read",reply:2,calls:[1,2],saved:{status:"Settled",claimGen:2},
    changes:["Pending","Dispatched","Invoked","Pending","Dispatched","Invoked","Settled"]
      .map((status,i)=>({status,claimGen:i === 0 ? 0 : i < 4 ? 1 : 2}))};
  const verify = x=>checkKernel([workerClaims,generationLaws,generationInstance(0,x)]);
  const {theorems} = verify(observation);
  assert.deepEqual(theorems.slice(-2),["Attempt0.observed","Attempt0.counted"].map(name=>({name,axioms:[]})));
  for (const mutate of [
    x=>x.mode="write", x=>x.reply=1, x=>x.saved.claimGen=1, x=>x.calls.pop(),
    x=>x.changes.splice(3,1), x=>x.changes[2].claimGen=2, x=>x.changes[6].claimGen=1
  ]) {
    const x = structuredClone(observation);
    mutate(x);
    assert.throws(()=>verify(x),/Lean rejected the evidence/);
  }
  assert.throws(()=>verify({...observation,reply:"1"}),/natural number/);
});

test("the advised instant is the earliest eligible work with boot and reservations fixed",()=>{
  const observations = [
    {at:-8,commands:[{status:"Pending"}],timers:[],wake:{kind:"RunnableNow"}},
    {at:0,commands:[{status:"Dispatched",attemptId:1,claimGen:2,local:true,lease:3}],
      timers:[{status:"Active",due:4}],reservations:[[1,1]],wake:{kind:"DueAt",dueAtMs:3}},
    {at:5,commands:[{status:"Dispatched",attemptId:2,claimGen:1,local:true,lease:5}],
      timers:[{status:"Cancelled",due:3}],reservations:[[2,1]],wake:{kind:"Blocked"}},
    {at:1,commands:[{status:"Dispatched",attemptId:1,claimGen:1,local:false,lease:9}],
      timers:[],reservations:[],wake:{kind:"RunnableNow"}}
  ];
  const {theorems} = checkKernel([wakeLaws,...observations.map((c,i)=>wakeInstance(i,c))]);
  assert.deepEqual(theorems.slice(-8).map(t=>t.name),[...wakeLaws.names,"Wake0","Wake1","Wake2","Wake3"]);
  assert.deepEqual(theorems.at(-1).axioms,["propext"]);
  for (const [i,edit] of [
    [0,c=>c.wake.kind="Blocked"],
    [1,c=>c.wake.dueAtMs--],
    [1,c=>c.wake.dueAtMs++],
    [1,c=>c.reservations[0][1]++],
    [2,c=>c.timers[0].status="Active"],
    [2,c=>c.reservations=[]],
    [3,c=>c.commands[0].local=true]
  ]) {
    const cut = structuredClone(observations[i]);
    edit(cut);
    assert.throws(()=>checkKernel([wakeLaws,wakeInstance(0,cut)]),/Lean rejected the evidence/);
  }
  assert.throws(()=>wakeInstance(0,{...observations[1],at:"0"}),/Invalid scheduler instant/);
  const source = wakeLaws.source.replace("if !here then some now","if !here then some d");
  assert.notEqual(source,wakeLaws.source);
  assert.throws(()=>checkKernel([{...wakeLaws,source}]),/Lean rejected the evidence/);
});

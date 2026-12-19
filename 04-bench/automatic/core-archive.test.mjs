import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { appendFileSync,cpSync,readFileSync,renameSync,symlinkSync,writeFileSync } from "node:fs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { compareArchive,recheck } from "../../compiler/bin/core/archive.mjs";
import { structural } from "../../compiler/bin/core/analysis.mjs";
import { checkInputs,profile } from "../../compiler/bin/core/identity.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { counts,rack,sound } from "./core-cases.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

function imported(t) {
  const {file,dir} = fixture(t,rack(counts[0],...sound[0]).replace("version 1",'version 1\nuse "./middle.gamma"'));
  const middle = join(dir,"middle.gamma"), leaf = join(dir,"leaf.gamma");
  writeFileSync(middle,'module Middle\nversion 1\nuse "./leaf.gamma"\nfn idle() -> Int { 99 }\n');
  writeFileSync(leaf,'module Leaf\nversion 1\nfn six() -> Int { 6 }\n// marker-for-source-digest\n');
  return {dir,file,leaf,middle,out:join(dir,"proof"),required:["calculations"]};
}

test("the archive binds all parsed inputs and the ordinary portable executable separately",async t=>{
  const {dir,file,middle,leaf,out,required} = imported(t);
  const r = await review(gamma,file,{out,required});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  assert.equal(r.completed,true);
  const [u] = r.subjects;
  assert.deepEqual(u.input.modules.map(x=>x.name),["Rack","Middle","Leaf"]);
  assert.deepEqual(u.input.modules.map(x=>x.digest),[file,middle,leaf].map(f=>hash(readFileSync(f))));
  assert.ok(r.profile.runtime.modules.some(x=>x.name === "sqlite-store.ts"));
  assert.deepEqual(r.profile.requested,required);
  const plain = join(dir,"ordinary.ts");
  execFileSync(gamma,["build",file,plain]);
  const bytes = readFileSync(join(out,u.artifact.file));
  assert.deepEqual(bytes,readFileSync(plain));
  assert.equal(hash(bytes),u.compiled);
  assert.equal(u.program,u.compiled);
  const text = readFileSync(join(out,"report.json"),"utf8");
  assert.ok(!text.includes("marker-for-source-digest") && !text.includes(dir));
  const stamp = profile({required});
  const subject = {file,report:u};
  checkInputs(gamma,[subject],{required},stamp);
  const other = structuredClone(stamp);
  other.runtime.modules.pop();
  assert.throws(()=>checkInputs(gamma,[subject],{required},other),/profile changed/);
  appendFileSync(leaf,"// a new explanation\n");
  const after = structural(gamma,file);
  assert.equal(after.report.program,u.program);
  assert.notEqual(after.report.input.plan,u.input.plan);
  assert.throws(()=>checkInputs(gamma,[subject],{required},stamp),/inputs changed/);
});

const json = v=>JSON.stringify(v,null,2)+"\n";
const checked = (t,root)=>{
  const {dir} = fixture(t,"");
  const archive = join(dir,"original");
  cpSync(root,archive,{recursive:true});
  assert.equal(compareArchive(root,archive).receipt.status,"reproduced");
  let n = 0;
  return function change(edit,pattern) {
    const report = JSON.parse(readFileSync(join(root,"report.json")));
    edit(archive,report);
    writeFileSync(join(archive,"report.json"),json(report));
    assert.throws(()=>compareArchive(root,archive),pattern);
    renameSync(archive,join(dir,"changed-"+(++n)));
    cpSync(root,archive,{recursive:true});
  };
};

test("an edited obligation and digest cannot stand in for the regenerated proof",async t=>{
  const {file,out,required} = imported(t);
  assert.equal((await review(gamma,file,{required,out})).status,"met");
  const change = checked(t,out);
  change((_,r)=>r.subjects[0].questions.pop(),/questions.length/);
  change((_,r)=>r.subjects[0].questions[0].status="proved",/questions.*status/);
  change((_,r)=>r.required=[],/required.length/);
  change((_,r)=>r.subjects[0].correspondence.guards.checked++,/guards.checked/);
  change((dir,r)=>{
    const proof = r.subjects[0].proofs.induction;
    const replacement = "(assert false)\n(check-sat)\n";
    writeFileSync(join(dir,proof.file),replacement);
    proof.digest = hash(replacement);
    proof.expected = ["unsat"];
  },/Changed evidence file induction.smt2/);
  change((dir,r)=>appendFileSync(join(dir,r.subjects[0].artifact.file),"// differ\n"),/program.ts/);
  change((dir,r)=>writeFileSync(join(dir,"extra.smt2"),"unused"),/Unexpected evidence/);
  change((dir,r)=>{
    const src = join(dir,r.subjects[0].traces[0].file);
    renameSync(src,src+".real");
    symlinkSync(src+".real",src);
  },/regular evidence file/);
  const stable = readFileSync(join(out,"report.json"));
  const ok = await recheck(gamma,file,{recheck:out,required});
  assert.equal(ok.status,"met",JSON.stringify(ok.failures));
  assert.equal(ok.recheck.digest,hash(stable));
  const less = await recheck(gamma,file,{recheck:out});
  assert.equal(less.status,"unverified");
  assert.equal(less.recheck.status,"mismatch");
  assert.deepEqual(readFileSync(join(out,"report.json")),stable);
});

test("the original caller and the observed receipt both have to match",async t=>{
  const {dir} = fixture(t,"");
  const out = join(dir,"proof"), app = join(import.meta.dirname,"../exp4-payments");
  const options = {peer:join(app,"payout-v2.gamma"),lean:true,required:["batch/cursor","caller/Ledger.record/own_receipt"]};
  const worker = join(app,"writer.gamma");
  const report = await review(gamma,worker,{...options,out});
  assert.equal(report.status,"met",JSON.stringify(report.failures));
  const proof = report.kernel;
  assert.equal(report.profile.lean,true);
  assert.deepEqual(proof.queues.map(q=>[q.trace,q.published]),[[0,2],[1,0]]);
  assert.equal(report.subjects[0].traces[1].target,"ticket/Storage.watch/repeat");
  const queueTheorems = proof.queues.flatMap(q=>q.theorems);
  assert.equal(queueTheorems.length,6);
  assert.deepEqual(proof.requests.laws,["empty","select","retire","issue"].map(k=>"Gamma.Requests."+k));
  const workerLaws = ["retirements","handoffs","direct","triggered","noCall","repeatRead"].map(n=>"Worker."+n);
  const outbox = ["excludesOld","final","path","simulation","write"].map(n=>"Gamma.Outbox."+n);
  assert.deepEqual(proof.outbox.laws,outbox);
  const observed = proof.outbox.histories.flatMap(h=>h.records);
  assert.equal(observed.length,proof.outbox.attempts);
  assert.ok(observed.length > proof.outbox.projections && proof.outbox.projections > 0);
  const expected = Array.from({length:proof.outbox.projections},(_,i)=>
    ["Attempt"+i+".observed","Attempt"+i+".counted"]).flat();
  assert.deepEqual([...new Set(observed.flatMap(r=>r.theorems))],expected);
  const wakeLaws = ["one","combine","scan","correct"].map(n=>"Gamma.Wake."+n);
  const wakes = Array.from({length:proof.wakes.projections},(_,i)=>"Wake"+i);
  assert.deepEqual(proof.wakes.laws,wakeLaws);
  assert.deepEqual([...new Set(proof.wakes.histories.flatMap(h=>h.proofs))],wakes);
  assert.deepEqual(proof.theorems.slice(6).map(t=>t.name),
    [...queueTheorems,...proof.requests.laws,...workerLaws,...outbox,...expected,...wakeLaws,...wakes]);
  assert.equal(proof.digest,hash(readFileSync(join(out,proof.file))));
  assert.equal(proof.output.digest,hash(readFileSync(join(out,proof.output.file))));
  const change = checked(t,out);
  change((_,r)=>r.subjects[1].input.modules.reverse(),/modules/);
  change((_,r)=>r.kernel.queues[0].published++,/published/);
  change((_,r)=>r.subjects[0].wakes.pop(),/wakes.length/);
  change((_,r)=>r.subjects[1].wakes[0].counts.Blocked++,/Blocked/);
  change((_,r)=>r.subjects[0].publications.pop(),/publications.length/);
  change((_,r)=>r.subjects[0].publications[0].interrupted="edited",/interrupted/);
  change((_,r)=>r.kernel.requests.admissions[0].width++,/width/);
  change((_,r)=>r.kernel.requests.laws.pop(),/laws.length/);
  change((_,r)=>r.kernel.wakes.histories[0].proofs.shift(),/proofs.length/);
  change((_,r)=>r.kernel.wakes.histories[1].digest="different",/digest/);
  change((_,r)=>r.kernel.outbox.histories.pop(),/histories.length/);
  change((_,r)=>r.kernel.outbox.histories[0].records[0].attemptId++,/attemptId/);
  change((_,r)=>r.kernel.outbox.histories[0].records[0].theorems.reverse(),/theorems/);
  change((_,r)=>r.kernel.theorems.pop(),/theorems.length/);
  for (const file of [proof.file,proof.output.file]) change((dir,r)=>{
    appendFileSync(join(dir,file),"-- altered\n");
    const info = file===proof.file ? r.kernel : r.kernel.output;
    info.digest = hash(readFileSync(join(dir,file)));
  },/Changed evidence file Review/);
  change((dir,r)=>{
    const row = r.subjects[0].traces[0], file = join(dir,row.file);
    const run = JSON.parse(readFileSync(file));
    const paid = run.steps.find(s=>s.resumed?.value?.tag === "Paid");
    paid.resumed.value.value.entry += "-changed";
    writeFileSync(file,json(run));
    row.digest = hash(json(run));
  },/Changed evidence file run-0.json/);
  change((dir,r)=>{
    const caller = join(dir,"peer","program.ts");
    writeFileSync(caller,readFileSync(join(dir,"program.ts")));
  },/Changed evidence file peer.*program.ts/);
  const fresh = await recheck(gamma,worker,{...options,recheck:out});
  assert.equal(fresh.status,"met",JSON.stringify(fresh.failures));
  assert.equal(fresh.recheck.status,"reproduced");
});

test("reproducing a failed gate leaves it failed, including saved TLC counterexamples",async t=>{
  const {dir,file} = fixture(t,`module Wait
version 1
event { End }
states v1 { Waiting terminal Done }
machine Wait() {
  init() => enter Waiting
  state Waiting { on End => enter Done }
}
contract { liveness finish: always (in Waiting ~> in Done) }`);
  const out = join(dir,"proof"), opts = {required:["model/Live_finish"],temporal:true};
  const first = await review(gamma,file,{...opts,out});
  assert.equal(first.status,"unverified");
  const second = await recheck(gamma,file,{...opts,recheck:out});
  assert.equal(second.status,"unverified");
  assert.equal(second.recheck.status,"reproduced",JSON.stringify(second.failures));
  assert.equal(second.recheck.rounds,1);
  assert.deepEqual(second.failures,first.failures);
  const change = checked(t,out);
  const result = r=>r.subjects[0].temporal.results[0];
  change((_,r)=>result(r).trace[0].vertex++,/trace.*vertex/);
  change((dir,r)=>{
    const out = result(r).output, path = join(dir,"temporal",out.file);
    const altered = readFileSync(path,"utf8").replace("Temporal property Live1_finish","Temporal property Other");
    writeFileSync(path,altered);
    out.digest = hash(altered);
  },/Cannot reproduce TLC evidence/);
  change((dir,r)=>appendFileSync(join(dir,"temporal",result(r).output.file),"\n"),/output.digest/);
  change(dir=>appendFileSync(join(dir,"temporal","Graph.dot"),"// differ\n"),/Graph.dot/);
  const blocked = await recheck(gamma,file,{...opts,recheck:out,monotone:true});
  assert.equal(blocked.recheck.status,"mismatch");
});

test("the shared schedule is tied to the final tables in either role order",async t=>{
  const dir = join(import.meta.dirname,"..","exp5-publish");
  const out = join(fixture(t,"").dir,"proof");
  const report = await review(gamma,join(dir,"indexer.gamma"),{
    peer:join(dir,"publish.gamma"),temporal:true,joint:true,out,
    required:["joint/flush","peer/model/fair/drain","joint/service/drain"]
  });
  assert.deepEqual(report.failures,[{id:"joint/service/drain",reason:"counterexample"}]);
  assert.equal(report.joint.inputs.task,report.subjects[1].temporal.projection.digest);
  assert.equal(report.joint.inputs.worker,report.subjects[0].temporal.projection.digest);
  assert.deepEqual(report.joint.histories.map(h=>[h.status,h.publications,h.rollbacks]),
    [["matched",0,1],["matched",2,0],["matched",0,0],["matched",0,0]]);
  const change = checked(t,out);
  change((_,r)=>r.joint.histories[0].rollbacks=0,/rollbacks/);
  change((_,r)=>r.joint.inputs.task=r.joint.inputs.worker,/joint.inputs.task/);
  change((_,r)=>r.joint.results.pop(),/joint.results.length/);
  change((dir,r)=>{
    const log = r.joint.results.find(q=>q.key === "service/drain").output;
    const path = join(dir,"joint",log.file);
    const edited = readFileSync(path,"utf8").replace("Temporal property Answers","Temporal property Other");
    writeFileSync(path,edited);
    log.digest = hash(edited);
  },/Cannot reproduce TLC evidence/);
  change(dir=>appendFileSync(join(dir,"joint","Graph.dot"),"\n"),/Graph.dot/);
});

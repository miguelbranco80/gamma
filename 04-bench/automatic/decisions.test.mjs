import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {decisions,decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {cases,wrap} from "../../compiler/bin/model/decision-rows.mjs";
import {program} from "../../compiler/bin/model/upgrade-store.mjs";
import {gamma} from "./choice-cases.mjs";

const baseline=readFileSync(join(import.meta.dirname,"../depot/packet/baseline.gamma"),"utf8");

function run(cwd,args,exit) {
  const r=spawnSync(gamma,["review",...args],{cwd,encoding:"utf8",timeout:180000,maxBuffer:16<<20});
  assert.ifError(r.error);
  assert.equal(r.status,exit,r.stderr+" "+r.stdout.slice(0,240));
  return r.stdout;
}

function open(t,source) {
  const cwd=mkdtempSync(join(tmpdir(),"gamma-decisions-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const file=join(cwd,"main.gamma");
  writeFileSync(file,source);
  const text=run(cwd,["main.gamma","--out","audit","--decisions"],0);
  const report=JSON.parse(readFileSync(join(cwd,"audit/report.json")));
  assert.equal(text,decisions(report,"audit")+"\n");
  assert.equal(report.status,"analyzed");
  assert.doesNotMatch(text,/undefined|\n\s*\n/);
  return {text,report,file,cwd};
}

// Handpicked histories. No inputs, states, view values or host receipts
// are taken from the automatic proof, coverage counts or examples.
async function count(file,reply=x=>x) {
  const p=await program(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"B",nowMs:()=>0});
  try {
    db.createInstance(p.machine,"job",{bin:"F",opening:{revision:17,expected:40}});
    const read=()=>p.views.v1(db.getState("job").state);
    let id=0;
    for (const [revision,badge,units,screen] of [
      [16,"old",40,"Count"],[17,"A",41,"Second count"],[17,"A",41,"Second count"],
      [17,"B",43,"Third count"],[17,"B",41,"Third count"],[17,"C",43,"Filing"],
    ]) {
      db.dispatchEvent(p.machine,"job",{kind:"Counted",eventId:String(id++),payload:{revision,badge,units}});
      assert.deepEqual(read(),{instruction:screen,ticket:""});
    }
    const requests=db.claimPendingOutbox("job",0,p.machine.protocol.command);
    assert.equal(requests.length,1);
    const [{kind,payload,attemptId,claimGen}]=requests;
    assert.equal(kind,"Register.file");
    db.dispatchEvent(p.machine,"job",{kind:kind+"::Filed",attemptId,claimGen,payload:reply("T-31")});
    return {payload,visible:read()};
  } finally {db.close();}
}

test("read all exit conditions, stored values, ignored calls and the actual ticket together",async t=>{
  const {text,file,cwd,report}=open(t,baseline);
  assert.match(text,/input\.revision ≠ saved\.stock\.revision → stay in Recount/);
  assert.match(text,/saved\.second is present and input\.badge = saved\.second\.value\.badge/);
  assert.match(text,/input\.units > saved\.stock\.expected \+ 3/);
  assert.match(text,/sent\.witness = \(saved\.first\.badge if input\.units = saved\.first\.units, else saved\.second\.value\.badge\)/);
  assert.match(text,/Counted, Moved → ignored/);
  assert.match(text,/Register.file::Filed → finish in Recorded · next = input/);
  assert.match(text,/Recorded \(final\).*ticket = saved/);
  assert.match(text,/UncertainCrash → finish in Trace/);
  assert.match(text,/Full evidence in audit\/report.json/);
  const expected={payload:{bin:"F",expected:40,revision:17,counted:43,witness:"B",confirmer:"C"},
    visible:{instruction:"Filed",ticket:"T-31"}};
  assert.deepEqual(await count(file),expected);
  assert.deepEqual(await count(file,()=>"unrelated"),{...expected,visible:{instruction:"Filed",ticket:"unrelated"}});
  assert.match(run(cwd,["main.gamma","main.gamma","--decisions"],2),/Use --decisions with one file/);
  assert.match(run(cwd,["main.gamma","--decisions","--recover"],2),/Use --decisions with one file/);
  assert.match(run(cwd,["main.gamma","--decisions","--brief"],2),/Use --decisions with one file/);
  function edit(effect) {
    const r=structuredClone(report);
    effect(r.evidence);
    return decisionLines(r).join("\n");
  }
  assert.equal(edit(e=>e.currentInduction.digest="unrelated"),"");
  assert.equal(edit(e=>e.currentExecutions.status="disagreement"),"");
  assert.doesNotMatch(edit(e=>e.startRules.claim.cells[0].to="Recorded"),/Start →/);
  assert.doesNotMatch(edit(e=>e.eventRules.rows[0].claim.cells.reverse()),/sent\.witness/);
  assert.doesNotMatch(edit(e=>e.callerActions.claim.rows.pop()),/→ ignored/);
  assert.doesNotMatch(edit(e=>e.readSafety.versions[0].arms.pop()),/ticket = saved/);
  // Remote decisions are checked independently of view-driven assignments.
  assert.match(edit(e=>e.replyAssignments.rows[0].claim.cells[0].to="Trace"),/next = input/);
  assert.doesNotMatch(edit(e=>{
    delete e.remoteRules;
    e.replyAssignments.rows[0].claim.cells[0].to="Trace";
  }),/next = input/);
  const missing=edit(e=>{delete e.remoteRules;delete e.replyTables;});
  assert.doesNotMatch(missing,/Register.file::Stale →/);
  assert.match(missing,/Outside this view · other replies · Filing \+ Register.file::Stale/);
});

test("the witness changes in the rule and on the actual queue when the wrong badge is copied",async t=>{
  const {file,text}=open(t,baseline.replace("previous.badge, next.badge","d.first.badge, next.badge"));
  assert.match(text,/sent.witness = saved.first.badge/);
  assert.doesNotMatch(text,/sent.witness = \(/);
  assert.equal((await count(file)).payload.witness,"A");
});

test("wrap whole quoted values and retain the polarity of presence and tag checks",()=>{
  const q=JSON.stringify("if  inside and   a \"quoted\" value with \\ and |");
  const line="    sent.name = "+q+" · next.label = "+q;
  const lines=wrap(line,28);
  assert.equal(lines.filter(s=>s.includes(q)).length,2);
  assert.equal(lines.map(x=>x.trim()).join(" "),line.trim());
  const when=(op,literal)=>cases([{condition:{all:[{left:"saved.answer.#isSome",op,literal}]}}])[0][1];
  assert.equal(when("==",true),"if saved.answer is present");
  assert.equal(when("!=",false),when("==",true));
  assert.equal(when("==",false),"if not (saved.answer is present)");
  assert.equal(when("!=",true),when("==",false));
});

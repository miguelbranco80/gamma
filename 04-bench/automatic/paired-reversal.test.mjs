import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {pairedAnswerLines} from "../../compiler/bin/model/paired-answer.mjs";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {subjects} from "../auto-holdout/subjects.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const {previous,source}=subjects.find(s=>s.id==="reserve/claim-conflict");

function compare(t,candidate=source,suffix="") {
  const dir=mkdtempSync(join(tmpdir(),"paired-reversal-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const files=[previous,candidate].map((s,i)=>{
    const name=join(dir,(i?"after":"before")+".gamma");
    writeFileSync(name,s+suffix);
    return name;
  });
  const out=join(dir,"out");
  const run=spawnSync(gamma,["review",...files,"--brief","--out",out],{encoding:"utf8",timeout:150000});
  assert.equal(run.status,1,run.stderr||run.stdout);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"changed");
  return {dir,files,report,text:run.stdout};
}

// A separate calendar awards one claim per room and time. All callers
// read the actual winner, whether directly or by lookup.
async function attempt({reserveMachine,reserveViews},occupied,timeout) {
  const room="5.11",slot="18:00",operation='["night","alice"]',customer="Alice";
  const ledger=new DatabaseSync(":memory:");
  ledger.exec("CREATE TABLE reservations (room TEXT, slot TEXT, owner TEXT, PRIMARY KEY(room,slot))");
  const claim=ledger.prepare("INSERT OR IGNORE INTO reservations VALUES (?,?,?)");
  if (occupied) claim.run(room,slot,"other");
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"desk",nowMs:()=>0});
  const calls=[];
  const runner=createRunner(reserveMachine,store,{execEmit:assert.fail,async execSend(c) {
    calls.push(c.kind);
    const q=c.payload;
    if (c.kind==="Calendar.check") return {tag:"Known"};
    assert.equal(q.room,room);
    assert.equal(q.slot,slot);
    if (c.kind==="Calendar.claim") {
      assert.equal(q.key,operation);
      claim.run(q.room,q.slot,q.key);
      if (timeout) return {tag:"TimedOut"};
    }
    const {owner}=ledger.prepare("SELECT owner FROM reservations WHERE room=? AND slot=?").get(q.room,q.slot);
    assert.equal(owner,occupied?"other":operation);
    return {tag:"Holder",value:owner};
  }});
  try {
    runner.create("job",{room,slot,operation,customer});
    await runner.pumpUntilQuiescent("job",4);
    assert.deepEqual(calls,["Calendar.check","Calendar.claim",...timeout?["Calendar.lookup"]:[]]);
    const state=runner.getState("job").state;
    assert.equal(state.tag,"Returned");
    assert.deepEqual(reserveViews.v1(state),{done:true,...state.value});
    return state.value;
  } finally {store.close();ledger.close();}
}

test("a different holder exchanges the two complete answers",async t=>{
  const {dir,files,report,text}=compare(t);
  const p=report.evidence.pairedAnswer;
  assert.equal(p.status,"sampled");
  assert.deepEqual(p.reversed.answers,p.answers.toReversed());
  assert.equal(p.reversed.sent,"sent.key");
  assert.equal(p.reversed.field,"reply");
  assert.equal(p.reversed.value,p.calls.at(-1).payload.key);
  assert.deepEqual([p.reversed.before,p.reversed.after].map(x=>x===p.reversed.value).sort(),[false,true]);
  assert.match(text,/Calendar\.claim::Holder .*reply [≠=] sent\.key/);
  assert.match(text,/reversed the answers/);
  const bindings=await Promise.all(files.map((f,i)=>{
    const generated=join(dir,"version"+i+".ts");
    execFileSync(gamma,["build",f,generated,"--local"],{stdio:"pipe"});
    return import(pathToFileURL(generated));
  }));
  const free={status:"Booked",detail:"5.11 18:00 for Alice"};
  const taken={status:"Conflict",detail:"5.11 18:00 is already taken"};
  for (const timeout of [false,true]) for (const occupied of [false,true]) {
    const results=await Promise.all(bindings.map(mod=>attempt(mod,occupied,timeout)));
    assert.deepEqual(results,occupied?[taken,free]:[free,taken]);
  }
  const d=report.evidence.sourceReplay?.change??report.evidence.search.change;
  assert.equal(pairedAnswerLines(report,d).length,2);
  p.reversed.answers.reverse();
  assert.deepEqual(pairedAnswerLines(report,d),[]);
});

test("exchanging labels while the rest of the answer differs is insufficient",t=>{
  const edit=source.replace('room + " " + slot + " is already taken"','"Check the desk"');
  assert.notEqual(edit,source);
  const {report,text}=compare(t,edit);
  assert.equal(report.evidence.pairedAnswer,undefined);
  assert.doesNotMatch(text,/reversed the answers/);
});

test("a matching holder must pass the reply check",t=>{
  const rule="\ncontract { enforce blocked on Calendar.claim::Holder(k, r, s, c, h) => h != k }\n";
  const {report,text}=compare(t,source,rule);
  assert.equal(report.evidence.pairedAnswer,undefined);
  assert.doesNotMatch(text,/reversed the answers/);
});

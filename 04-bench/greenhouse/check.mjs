// Compare the expected transitions with the machine we ran,
// its settled SQLite commands and the host's book of meter readings.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";

const dir=resolve(process.argv[2]);
const text=(...parts)=>readFileSync(join(dir,...parts),"utf8");
const digest=x=>createHash("sha256").update(x).digest("hex");
const oracle=JSON.parse(text("oracle.json"));
const summary=JSON.parse(text("summary.json"));
assert.equal(oracle.allowance,10);
const expected={
  garden:["sum","input"],equivalent:["sum","input"],
  reset:["last","input"],asked:["sum","saved.asked"],
};

function readLaw(name) {
  const report=JSON.parse(text(name,"evidence","report.json"));
  const [subject]=report.evidence.core.subjects;
  assert.ok(report.evidence.core.completed);
  // --local changes only the runtime import in the executed file.
  const code=text(name,"app.ts").replace(/} from "[^"\n]*runtime\/src\/index\.ts";/,'} from "@gamma/runtime";');
  assert.equal(digest(code),subject.program);
  const [mode,amount]=expected[name];
  // Check the same fixed example, including two partial deliveries, on
  // every version. No report from the verifier supplies an expectation.
  const test=readFileSync(join(import.meta.dirname,"garden.test.gamma"),"utf8");
  const sample=join(dir,name,"garden.test.gamma");
  writeFileSync(sample,test);
  const run=spawnSync(resolve(import.meta.dirname,"../../compiler/bin/gamma"),["test",sample,"--json"],
    {encoding:"utf8",timeout:60000});
  assert.ifError(run.error);
  const result=JSON.parse(run.stdout);
  assert.equal(result.digest,digest(test));
  assert.equal(result.programs[0].digest,subject.program);
  const correct=mode==="sum" && amount==="input";
  assert.equal(run.status,correct ? 0 : 1,run.stdout);
  assert.equal(result.status,correct ? "passed" : "failed");
  if (!correct) assert.match(result.example.error,/Expected v1/);
  return {mode,amount};
}

function checkStore(name,key,trial) {
  const db=new DatabaseSync(join(dir,name,key+".sqlite"),{readOnly:true});
  try {
    const commands=db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all().map((r,i)=>{
      assert.deepEqual([r.instance_id,r.attempt_id,r.kind,r.status,r.readonly,r.timeout_ms],
        ["day",i+1,"Pump.pour","Settled",0,30000]);
      return JSON.parse(r.payload_json);
    });
    assert.deepEqual(commands,trial.commands);
    assert.deepEqual(commands,trial.trace.filter(t=>t.sent).map(({bed,litres})=>({bed,litres})));
    const row=db.prepare("SELECT context_json,state_json FROM envelopes WHERE id = 'day'").get();
    assert.deepEqual(JSON.parse(row.context_json),{allowance:oracle.allowance});
    const [phase,left]=trial.trace.at(-1).after;
    const tag=({ready:"Open",closed:"Closed",check:"Inspect"})[phase];
    assert.deepEqual(JSON.parse(row.state_json),left===null?{tag}:{tag,value:left});
  } finally {db.close();}
}

// Check each actual reading, including a refusal between two debits.
// The proof describes reported numbers. The owner's ledger uses
// independent measurements. A faulty adapter can separate the two.
function checkBalance(law,trial) {
  let charged=0, measured=0, violation=false;
  for (const row of trial.trace) {
    if (row.sent!==(row.litres<=oracle.allowance-measured)) violation=true;
    if (row.sent && Number.isInteger(row.answer) && row.answer<=row.litres) measured+=row.answer;
    assert.equal(row.measuredTotal,measured);
    const [phase,left]=row.after;
    if (phase==="check") {
      assert.equal(left,null);
      continue;
    }
    if (row.sent && Number.isInteger(row.reported) && row.reported<=row.litres) {
      const debit=law.amount==="input"?row.reported:row.litres;
      charged=law.mode==="sum"?charged+debit:debit;
    }
    assert.equal(oracle.allowance-left,charged,"wrong running amount");
    if (left!==oracle.allowance-measured) violation=true;
  }
  assert.equal(violation,trial.issues.length>0);
  return violation;
}

let stores=0,steps=0,rejected=0;
for (const name of Object.keys(expected)) {
  const law=readLaw(name);
  assert.equal(typeof summary[name].sameBrief,"boolean");
  const cases=oracle.files[name];
  assert.equal(Object.keys(cases).length,8);
  for (const [key,trial] of Object.entries(cases)) {
    checkStore(name,key,trial);
    if (checkBalance(law,trial)) rejected++;
    stores++;
    steps+=trial.trace.length;
  }
  assert.throws(()=>checkBalance({...law,mode:law.mode==="sum"?"last":"sum"},cases.repeat),/wrong running amount/);
  assert.throws(()=>checkBalance({...law,amount:law.amount==="input"?"saved.asked":"input"},cases.partial),/wrong running amount/);
  if (name==="garden") {
    checkStore(name,"adapter",oracle.badAdapter);
    assert.equal(checkBalance(law,oracle.badAdapter),true);
    assert.ok(oracle.badAdapter.issues.length);
    assert.equal(oracle.badAdapter.trace[0].reported,6);
    assert.equal(oracle.badAdapter.trace[0].answer,2);
    assert.equal(oracle.badAdapter.trace[0].after[1],4);
  }
}
assert.deepEqual([stores,rejected],[32,5]);
console.log({stores,steps,businessMismatches:rejected,adapterMismatches:1});

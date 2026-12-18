import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {answeredDisplays} from "../../compiler/bin/model/display-fields.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {invoke,stripped} from "./bare.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const archive=stripped("04-bench/exp6-first-use/files/main.gamma");
function examine(t,source) {
  const {dir,file}=fixture(t,source);
  const x=invoke(dir,gamma,["review",file,"--out","audit"]);
  assert.equal(x.status,0,x.stderr+x.stdout.slice(0,450));
  const r=JSON.parse(readFileSync(join(dir,"audit/report.json"),"utf8"));
  return {dir:join(dir,"audit/current"),file,lines:answeredDisplays(r.evidence),full:x.stdout,r};
}

test("the sent value, two possible answers and the actual public value come from the same handoffs",async t=>{
  const {r,lines,full,dir,file}=examine(t,archive);
  const e=r.evidence;
  assert.equal(lines.length,2);
  assert.match(lines[0],/Vault.publish sent digest="input-0". Stored\("input-1"\) → Archived, v1.digest="input-0"/);
  assert.match(lines[1],/Vault.lookup sent digest="input-0". Found\("input-1"\) → Archived, v1.digest="input-0"/);
  for (const line of lines) {
    assert.ok(brief(r).includes(line));
    assert.ok(full.includes(line));
  }
  rerunProof(e.currentInduction.outgoing,dir,["unsat"]);
  for (const row of e.displayFields.rows) {
    rerunProof(row,dir,["sat","unsat"]);
    assert.deepEqual(row.samples[0].call,row.samples[1].call);
  }
  for (const mutate of [
    e=>e.displayFields.rows[0].samples[0].call.payload.digest="another",
    e=>e.displayFields.rows[0].samples[1].call.claimGen++,
    e=>e.displayFields.rows[1].samples[0].trace.at(-1).event.attemptId++,
    e=>e.displayFields.rows[0].samples[0].answer.digest="edited",
    e=>e.displayFields.rows[1].proof.expected.pop(),
    e=>e.currentInduction.outgoing.rows.pop(),
    e=>e.launchFields.rows.pop(),
    e=>e.currentExecutions.program.digest="stale",
  ]) {
    const edited=structuredClone(e);
    mutate(edited);
    assert.deepEqual(answeredDisplays(edited),[]);
  }
  // Choose distinct strings independently of every generated sample.
  const {bindings:{archiveMachine:m,archiveViews:views}}=await compile(gamma,file);
  for (const fallback of [false,true]) {
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"desk",nowMs:()=>0});
    try {
      const calls=[];
      const runner=createRunner(m,store,{execSend({kind,payload}) {
        calls.push(kind);
        if (kind==="Vault.inspect") return {tag:"Vacant"};
        assert.equal(payload.ticket,"letter");
        assert.equal(payload.digest,"wanted");
        if (kind==="Vault.publish") return fallback?{tag:"Unavailable"}:{tag:"Stored",value:"other"};
        assert.equal(kind,"Vault.lookup");
        return {tag:"Found",value:"other"};
      },execEmit:assert.fail});
      runner.create("item",{id:"letter",data:"content",sha256:"wanted"});
      await runner.pumpUntilQuiescent("item");
      assert.equal(calls.length,fallback?3:2);
      assert.deepEqual(views.v1(runner.getState("item").state),{phase:"archived",digest:"wanted"});
    } finally {store.close();}
  }
});

test("field spelling supplies no relation and a second equal origin makes the choice ambiguous",t=>{
  const renamed=archive.replaceAll("digest: String, timeout","batch_code: String, timeout");
  const changed=renamed.replaceAll("Vault.publish(id, data, sha256","Vault.publish(id, sha256, sha256");
  const {lines}=examine(t,changed);
  assert.equal(lines.length,1);
  assert.match(lines[0],/Vault.lookup sent batch_code=.*v1.digest=/);
});

test("an executable receipt requirement prevents the corresponding displayed mismatch",t=>{
  const guarded=archive+"\ncontract { enforce bound on Vault.publish::Stored(t,b,d,result) => result == sha256 }\n";
  const {lines}=examine(t,guarded);
  assert.equal(lines.length,1);
  assert.match(lines[0],/Vault.lookup sent digest=/);
});

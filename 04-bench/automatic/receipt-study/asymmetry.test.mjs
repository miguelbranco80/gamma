import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {checkedAsymmetry,receiptAsymmetry} from "../../../compiler/bin/model/receipt-asymmetry.mjs";
import {fixture,gamma} from "../choice-cases.mjs";

const source=n=>readFileSync(join(import.meta.dirname,n+".gamma"),"utf8");

async function compare(t,code) {
  const {file,dir}=fixture(t,code);
  const facts=sourceFacts(gamma,file,dir);
  assert.equal(facts.status,"proved",facts.error);
  const r=await receiptAsymmetry(gamma,file,facts);
  if (r) assert.ok(["sampled","open"].includes(r.status),r.error);
  const report=JSON.parse(JSON.stringify(r??null));
  const rows=checkedAsymmetry(report,facts,dir);
  assert.equal(rows.length,report?.rows.length??0);
  return {facts,dir,report,rows};
}

const cases=[
  ["cutting","Packed","Review","direct",["design.pattern","design.thickness","design.tint"]],
  ["exchange","HandedOver","CheckAtDesk","direct",["permit"]],
  ["gallery","Released","Manual","direct",["marked"]],
  ["weigh","Cleared","Inspect","recovered",["vehicle"]]
];

for (const [name,target,other,changed,fields] of cases) test(name+" · compare a single edit on both routes",async t=>{
  const {rows,report}=await compare(t,source(name));
  assert.equal(report.stats.replays,fields.length*8);
  assert.deepEqual(report.gaps,[]);
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const found=rows.filter(x=>x.loss===loss);
    assert.deepEqual(found.map(r=>r.field).sort(),fields.map(k=>"input."+k));
    for (const {sample:s,required} of found) {
      const c=s.control;
      assert.equal(c.changed,changed);
      assert.deepEqual([c.direct,c.recovered,s.direct,s.recovered].map(x=>x.ending.tag),
        [target,target,changed==="direct"?other:target,changed==="direct"?target:other]);
      assert.deepEqual(c.direct.ending.views,c.recovered.ending.views);
      assert.notDeepEqual(s.direct.ending.views,s.recovered.ending.views);
      for (const pair of [c,s]) {
        const direct=pair.direct.history,recovered=pair.recovered.history;
        assert.equal(recovered.reboots.length,Number(loss==="UncertainCrash"));
        assert.equal(recovered.read.boot,loss==="UncertainCrash"?2:1);
        assert.equal(direct.writeStatus,"Settled");
        assert.equal(recovered.writeStatus,"Settled");
        assert.equal(recovered.readStatus,"Settled");
        assert.deepEqual(direct.records,recovered.records);
        const receipt=direct.inputs[0].event.payload;
        assert.deepEqual(receipt,recovered.inputs[1].event.payload);
        const initial=s.start.inputs[0].init;
        if (name==="cutting") {
          assert.equal(receipt.batch,initial.number);
          assert.ok(receipt.width>=initial.span);
          assert.equal(pair.direct.ending.views.v1.status,pair===s?"Hold":"Packed");
        } else if (name==="weigh") {
          assert.equal(receipt.docket,initial.token);
          assert.equal(receipt.gross-receipt.tare,initial.cargo);
          assert.equal(receipt.vehicle===initial.van,pair===c);
          assert.equal(pair.recovered.ending.views.v1.state,pair===c?"Release":"Check");
          assert.equal(required.fact.b,"start.van");
        } else if (name==="gallery") {
          assert.equal(receipt.marked,pair===c);
          assert.equal(receipt.batch,initial.transfer);
          assert.equal(receipt.station,initial.branch);
          assert.equal(pair.recovered.ending.views.v1.text,"Travel");
        } else {
          assert.equal(receipt.permit===initial.order.permit,pair===c);
          assert.equal(pair.direct.ending.views.v1.phase,pair===s?"See staff":"Issued");
        }
      }
    }
  }
});

test("equal checks, hidden differences, unrelated lookups and runtime refusals supply no finding",async t=>{
  const g=source("gallery");
  const guarded=expr=>g+"\ncontract { enforce receipt on LoanDesk.find::Found(code, r) => "+expr+" }\n";
  for (const code of [
    source("captions"),source("dub"),
    g.replace("if r.batch","if r.marked && r.batch"),
    g.replace("r.marked && ",""),
    g.replace("LoanDesk.find(transfer, timeout:",'LoanDesk.find("literal", timeout:'),
    g.replace(/Released\(s\) => Badge .*/, 'Released(s) => Badge { text: "Ask", pass: "" }'),
    g.replace("if r.batch","if r.marked && r.batch").replace("Released(r.slip)","Released(r.batch)")
  ]) assert.deepEqual((await compare(t,code)).rows,[]);
  assert.equal((await compare(t,guarded("r.batch == code"))).rows.length,2);
  const blocked=await compare(t,guarded("r.marked"));
  assert.equal(blocked.rows.length,0);
  assert.ok(blocked.report.gaps.includes("ContractError"));
});

test("a disjunction allows two independent edits in the gallery",async t=>{
  const g=source("gallery").replace("marked: Bool","marked: Bool, approved: Bool")
    .replace("if r.marked","if (r.marked || r.approved)");
  const {rows}=await compare(t,g);
  assert.equal(rows.length,4);
  for (const {required,sample:s} of rows) {
    assert.equal(required.fact.op,"or");
    const before=s.control.direct.history.inputs[0].event.payload,after=s.direct.history.inputs[0].event.payload;
    assert.notEqual(before.marked,before.approved);
    assert.equal(after.marked || after.approved,false);
  }
});

test("losing a proof, command, receipt, edit or reboot hides the whole comparison",async t=>{
  const {rows,facts,report,dir}=await compare(t,source("weigh"));
  assert.equal(rows.length,2);
  for (const damage of [
    (x,f)=>f.guards.checked--,
    (x,f)=>f.prerequisites.pop(),
    (x,f)=>f.outgoing.rows.pop(),
    (x,f)=>f.proof.digest="other",
    x=>x.rows[0].required.lines.pop(),
    x=>x.rows[0].sample.control.direct.history.inputs[0].event.payload.docket="alien",
    x=>x.rows[0].sample.write.payload.truck="other",
    x=>x.rows[0].sample.control.changed="direct",
    x=>x.rows[1].sample.recovered.history.reboots.pop(),
    x=>x.rows.pop()
  ]) {
    const [r,f]=structuredClone([report,facts]);
    damage(r,f);
    assert.deepEqual(checkedAsymmetry(r,f,dir),[]);
  }
  for (const proof of [facts.proof,facts.outgoing.proof,facts.guards.proof,facts.assignments.proof]) {
    const path=join(dir,proof.file),bytes=readFileSync(path);
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
    writeFileSync(path,"(check-sat)");
    assert.deepEqual(checkedAsymmetry(report,facts,dir),[]);
    writeFileSync(path,bytes);
  }
  assert.deepEqual(checkedAsymmetry(report,facts,dir),rows);
});

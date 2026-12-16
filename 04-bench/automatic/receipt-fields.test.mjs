// The independent 32-receipt-per-route oracle is in radio/reply-guards.test.mjs.
// Here ask if ordinary one-file review obtains a concrete distinguishing pair.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { invoke } from "./bare.mjs";
import { cases, gamma } from "../auto-holdout/radio/prepare.mjs";
import { receiptFields } from "../../compiler/bin/model/receipt-fields.mjs";

function inspect(t, source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-station-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"app.gamma"),source);
  const out = invoke(dir,gamma,["review","app.gamma","--out","proof"]);
  const r = JSON.parse(readFileSync(join(dir,"proof/report.json")));
  assert.equal(out.status,0,out.stdout);
  assert.equal(r.status,"analyzed");
  const { receiptPaths:p,afterLoss:loss,currentExecutions:x } = r.evidence;
  assert.equal(p.status,"sampled",p.error);
  assert.equal(p.program.digest,x.program.digest);
  assert.equal(p.program.digest,loss.digest);
  assert.equal(p.samples.length,1);
  const [s] = p.samples;
  assert.equal(s.type,"Cue");
  assert.equal(s.write.kind,"Playout.queue");
  assert.equal(s.recovered.history.read.kind,"Playout.lookup");
  const { cue } = s.write.payload;
  assert.notEqual(cue.slot,cue.track);
  for (const { direct,recovered } of [s,s.control].filter(Boolean)) {
    const [now] = direct.history.inputs;
    const [lost,found] = recovered.history.inputs;
    assert.equal(now.event.kind,"Playout.queue::Booked");
    assert.equal(lost.event.kind,"Playout.queue::TimedOut");
    assert.equal(lost.atMs-now.atMs,3000);
    assert.equal(found.event.kind,"Playout.lookup::Found");
    assert.deepEqual(now.event.payload,found.event.payload);
    assert.deepEqual(direct.history.records,[{method:"Playout.queue",payload:{cue}}]);
    assert.deepEqual(direct.history.records,recovered.history.records);
    assert.deepEqual(recovered.history.read.payload,s.recovered.history.read.payload);
  }
  return { s,cue,text:out.stdout };
}

test("a reply for another station changes only the immediate answer", t=>{
  const {s,cue,text} = inspect(t,cases.find(c=>c.test==="rival").source);
  assert.deepEqual(s.matching,["station","slot"].map(read=>({write:"cue."+read,read,type:"String",via:"induction"})));
  assert.deepEqual(s.recovered.history.read.payload,{station:cue.station,slot:cue.slot});
  assert.deepEqual(s.difference,{path:["views","v1","prompt"],before:"Check the console",after:"Queued"});
  const other = s.direct.history.inputs[0].event.payload;
  assert.notEqual(other.station,cue.station);
  assert.deepEqual({...other,station:cue.station},cue);
  assert.deepEqual(s.control.direct.history.inputs[0].event.payload,cue);
  assert.equal(s.control.changed,"direct");
  assert.deepEqual(s.control.field,{path:["station"],before:other.station,after:cue.station});
  assert.deepEqual(s.control.direct.ending,s.recovered.ending);
  assert.deepEqual(s.control.recovered.ending,s.recovered.ending);
  assert.match(text,/Changing station .* changed only the direct answer/);
});

test("a matching public result can coexist with the wrong lookup key",t=>{
  for (const key of ["slot","track"]) {
    const { s,cue } = inspect(t,cases.find(c=>key==="slot" ? c.kind==="base" : c.test==="restart").source);
    assert.equal(s.difference,undefined);
    assert.equal(s.matching.find(m=>m.read==="slot").write,"cue."+key);
    assert.deepEqual(s.recovered.history.read.payload,{station:cue.station,slot:cue[key]});
  }
});

test("coincidental equality, aliasing and a changed program leave the nested mapping open",()=>{
  const p = {info:{digest:"same"},layout:{types:{Box:["record",{id:"String",note:"String"}]}}};
  const fields = [{name:"key",equal:[{from:"box.id",via:"induction"}]}];
  const proof = {status:"analyzed",digest:"same",rows:[{kind:"read",write:"X.file",operation:"X.read",direct:true,fields}]};
  const args = [{name:"box",type:"Box",value:{id:"one",note:"one"}}];
  const item = {name:"key",type:"String",value:"one"};
  const match = (evidence,items=[item])=>receiptFields(p,evidence,{kind:"X.file"},{kind:"X.read"},args,items);
  assert.equal(match(undefined),undefined);
  assert.equal(match({...proof,digest:"old"}),undefined);
  assert.equal(match({...proof,status:"unverified"}),undefined);
  assert.equal(match(proof,[{...item,type:"Alias"}]),undefined);
  assert.equal(match(proof,[{...item,value:"other"}]),undefined);
  assert.deepEqual(match(proof),[{write:"box.id",read:"key",type:"String",via:"induction"}]);
  fields.push({...fields[0],name:"again"});
  assert.equal(match(proof,[item,{...item,name:"again"}]),undefined);
  fields.pop();
  fields[0].equal.push({from:"box.note",via:"induction"});
  assert.equal(match(proof),undefined);
  fields[0].beforeReply = fields[0].equal.slice(0,1);
  fields[0].equal = [];
  assert.equal(match(proof),undefined);
});

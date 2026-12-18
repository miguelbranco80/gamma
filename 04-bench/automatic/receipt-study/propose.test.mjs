import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,sameValue,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {corpus} from "../bare.mjs";
import {questions} from "./propose.mjs";

const file=name=>join(import.meta.dirname,name+".gamma");
const lines=r=>r.ranked.map(t=>t.event+" "+t.link);
const first=[
  "Booth.patch::Set reply.target == sent.route",
  "Booth.patch::Set reply.target.show == sent.route.show",
  "Booth.inspect::Current reply.target == sent.route",
  "Booth.inspect::Current reply.target.show == sent.route.show",
  "Booth.normalize::Name reply == sent.label",
];

test("first freeze · the nested duplicate cost a slot and neither Exchange policy was found",async()=>{
  const captions=await questions(file("captions"),1);
  assert.deepEqual(lines(captions),first);
  assert.deepEqual(captions.top,first.slice(0,3).map(s=>s.replace(" "," · require ")+"?"));
  const exchange=await questions(file("exchange"),1);
  assert.deepEqual(exchange.ranked,[]);
  assert.deepEqual(exchange.noLink,["Depot.issue::Printed","Depot.reprint::Printed"]);
  assert.match(exchange.gaps.join(" "),/repeated Stop/);
});

test("second freeze · preserve both false suggestions and the missed scan check",async()=>{
  const cutting=await questions(file("cutting"),2);
  assert.deepEqual(lines(cutting),["Cutter.cut::Finished reply.design == sent.item"]);
  assert.equal(cutting.ranked[0].witness.result.state,"Review");
  assert.deepEqual(cutting.noLink,["Cutter.scan::Ready"]);
  const dub=await questions(file("dub"),2);
  assert.deepEqual(lines(dub),["Studio.publish::Staged reply == sent.ref"]);
  assert.equal(dub.declined[0].event,"Studio.render::Ready");
});

test("after unblinding · only a replay of the first round",async()=>{
  const captions=await questions(file("captions"),2);
  assert.deepEqual(lines(captions),[first[0],first[2],
    "Booth.patch::Set reply.enabled == sent.active",
    "Booth.inspect::Current reply.enabled == Booth.patch.active",first[4]]);
  const exchange=await questions(file("exchange"),2);
  assert.deepEqual(lines(exchange),["Depot.reprint::Printed reply.permit == sent.reference"]);
  assert.deepEqual(exchange.ranked[0].witness.result.controls,[
    {direct:"HandedOver",recovered:"HandedOver"},
    {direct:"CheckAtDesk",recovered:"HandedOver"},
  ]);
});

function strip(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-receipt-study-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const base=join(dir,"sources");
  return corpus(base).filter(r=>r.executable).map(r=>join(base,r.file));
}

test("workload on stripped sources · six questions, then five",async t=>{
  const programs=strip(t);
  assert.equal(programs.length,22);
  for(const round of [1,2]) {
    const found=[];
    for(const path of programs) {
      const r=await questions(path,round);
      assert.ok(r.top.length<=3);
      found.push(...lines(r));
    }
    assert.deepEqual(found,[
      ...(round===1?["Bank.approve::Approved reply == sent.id"]:[]),
      "Repository.find::Known reply.change == sent.edit",
      "Objects.inspect::Present reply == sent.blob",
      "Repository.find::Known reply.accepted == Repository.apply.accept",
      "Vault.publish::Stored reply == sent.digest",
      "Vault.lookup::Found reply == sent.digest",
    ]);
  }
});

// Independent hand-authored adapter. Holding the actual ticket fixed,
// is the proposed decision link equivalent to the original predicates?
test("the earlier request bit and the two receipt conditions can all disagree",async t=>{
  const paths=strip(t),gamma=join(import.meta.dirname,"../../../compiler/bin/gamma");
  const load=async name=>(await compile(gamma,paths.find(p=>p.endsWith("/exp5-publish/"+name+".gamma")))).bindings;
  const {publishMachine, publishViews}=await load("publish");
  const {indexerMachine}=await load("indexer");
  const outcomes=new Set();
  const change={operation:"one",channel:"draft",base:"A",blob:"data"};
  for(const observed of ["A","B"]) for(const previous of ["A","B"])
  for(const revision of [previous,"C"]) for(const accepted of [false,true]) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"new",nowMs:()=>0});
    try {
      const receipt={change,previous,revision,accepted};
      const link=db.linkWriter(publishMachine,indexerMachine,(s,r)=>sameValue(s,change)&&sameValue(receipt,r));
      let bit;
      const service={execEmit:assert.fail,execSend({kind,payload}){
        if(kind==="Objects.inspect") return {tag:"Present",value:payload.blob};
        assert.deepEqual(payload.edit,change);
        if(kind==="Repository.current") return {tag:"Head",value:observed};
        if(kind==="Repository.apply") {
          bit=payload.accept;
          assert.equal(bit,observed===change.base);
          return {tag:"Stored"};
        }
        assert.equal(kind,"Repository.find");
        return {tag:"Known",value:receipt};
      }};
      const desk=createRunner(publishMachine,db,service),worker=createRunner(indexerMachine,db,service);
      desk.create(change.operation,change);
      await desk.pump(change.operation);
      await worker.pumpUntilQuiescent(link.flush());
      const view=publishViews.v1(desk.getState(change.operation).state);
      assert.equal(view.status,accepted?"Published":"Conflict");
      assert.equal(typeof bit,"boolean");
      outcomes.add([accepted===bit,accepted===(change.base===previous),accepted===(revision!==previous)].join());
    } finally {db.close();}
  }
  assert.equal(outcomes.size,8);
});

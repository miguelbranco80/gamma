// The scalar plan keeps a fresh value for each append. Corrupt only
// the arguments of the returned append, never the program or its guard.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {test} from "node:test";
import {gamma} from "./choice-cases.mjs";
import {withViews} from "../../compiler/bin/model/decision-coverage.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {checkSourceGuards} from "../../compiler/bin/model/guard-source.mjs";
import {checkSourceViews} from "../../compiler/bin/model/view-source.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";

const source=name=>join(import.meta.dirname,"..",name+".gamma");
const raw=file=>JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
function corrupt(p,id) {
  const q=structuredClone(p);
  const term=q.joins.find(([result])=>result===id);
  assert.ok(term,id);
  [term[1],term[2]]=[term[2],term[1]];
  assert.equal(checkSourceGuards(q).checked,checkSourceGuards(p).checked);
  return q;
}

test("the right payout exit can still swap a check suffix or the payment prefix",()=>{
  const p=raw(source("exp2-payout/payout"));
  assert.deepEqual([compare(p).checked,compare(p).open],[260,0]);
  const init=p.handlers.find(h=>h.event===null).routes[0];
  for (const role of ["budget","compliance"]) {
    const key="saved."+role+".#Some.check_id";
    assert.throws(()=>compare(corrupt(p,init.updates[key])),new RegExp(key));
  }
  const issue=p.handlers.find(h=>h.event==="Approve").routes.find(r=>r.updates["saved.key"]);
  const key=issue.updates["saved.key"];
  assert.equal(issue.sends.find(s=>s.operation==="Bank.bank_payout").fields["sent.key"],key);
  assert.throws(()=>compare(corrupt(p,key)),/saved\.key.*sent\.key/);
});

test("the helper producing Pi's message must keep both items on every call",()=>{
  const p=raw(source("exp7-pi/proposal"));
  assert.deepEqual([compare(p).checked,compare(p).open],[27,0]);
  const calls=p.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends)).filter(s=>"sent.text" in s.fields);
  assert.deepEqual(calls.map(s=>s.operation),["Tools.finish","Tools.receipt","Tools.receipt"]);
  for (const send of calls) {
    const q=corrupt(p,send.fields["sent.text"]);
    assert.throws(()=>compare(q),new RegExp(send.operation+".*sent.text"));
  }
});

test("each room result compares both messages on the direct and recovery paths",async t=>{
  const file=source("exp6-first-use/rooms/main"),p=withViews(raw(file));
  assert.equal(compare(p).open,0);
  assert.equal(checkSourceViews(p).open,0);
  const {bindings:{reserveMachine:m,reserveViews:views}}=await compile(gamma,file);
  const args={operation:"ticket",room:"星",slot:"12h",customer:"Lia"};
  for (const recovery of [false,true]) {
    const op=recovery?"lookup":"claim";
    const route=p.handlers.find(h=>h.event==="Calendar."+op+"::Holder").routes[0];
    const detail=route.updates["saved.detail"];
    assert.equal(route.views.fields["v1.detail"],detail);
    const def=p.smt.split("\n").find(l=>l.startsWith("(define-fun "+detail+" "));
    const [,booked,conflict]=def.match(/\(ite \w+ (x\d+) (x\d+)\)/);
    for (const ok of [false,true]) {
      const db=new SqliteGammaStore({dbPath:":memory:",bootId:"rooms",nowMs:()=>10});
      t.after(()=>db.close());
      db.createInstance(m,"id",args);
      const reply=(kind,payload)=>{
        const [{attemptId,claimGen}]=db.claimPendingOutbox("id",10,m.protocol.command);
        assert.ok(db.dispatchEvent(m,"id",{kind:"Calendar."+kind,attemptId,claimGen,payload}).accepted);
      };
      reply("check::Known");
      if (recovery) reply("claim::TimedOut");
      reply(op+"::Holder",ok?args.operation:"other");
      assert.deepEqual(views.v1(db.getState("id").state),{done:true,status:ok?"Booked":"Conflict",
        detail:ok?"星 12h for Lia":"星 12h is already taken"});
      const q=corrupt(p,ok?booked:conflict);
      // The final read faithfully copies the incorrect saved field.
      assert.equal(checkSourceViews(q).checked,checkSourceViews(p).checked);
      assert.throws(()=>compare(q),new RegExp("Calendar."+op+"::Holder.*saved.detail"));
    }
  }
});

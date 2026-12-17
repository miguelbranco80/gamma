import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ArithmeticError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {valueText} from "../../compiler/bin/model/event-rule-text.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const air=readFileSync(join(import.meta.dirname,"../aircheck/desk.gamma"),"utf8");
const max=Number.MAX_SAFE_INTEGER;

async function trial(t,source) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true});
  const report=await eventRules(gamma,file,plan.digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedRules(JSON.parse(JSON.stringify(report)),plan.digest);
  const {machine}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"real",nowMs:()=>1});
  t.after(()=>db.close());
  function amend(row,change) {
    const cells=structuredClone(row.claim.cells);
    change(cells);
    const h=plan.handlers.find(h=>h.from===row.state && h.event===row.event);
    proveCases(plan,h,cells);
  }
  return {rows,db,machine,amend};
}

const adjustment=`module Meter version 1
event { Tick { open: Bool, adjustment: Option<Int>, units: Int } }
states v1 { Counting terminal Kept(Int) terminal Stopped }
machine Meter() {
  init() => enter Counting
  state Counting {
    on Tick(t) => if t.open { enter Kept(t.units / 3) } else { enter Stopped }
  }
}`;

test("a computed value uses integer division on both sides of zero",async t=>{
  const {rows:[row],db,machine}=await trial(t,adjustment);
  const [{value}]=row.claim.cells.find(c=>c.to==="Kept").values;
  assert.equal(valueText(value,"Int"),"trunc(input.units / 3)");
  for (const units of [-max,-5,-4,-3,-2,0,2,3,4,5,max]) {
    const input={units,open:true,adjustment:{tag:"None"}};
    const id="run"+units;
    db.createInstance(machine,id,{});
    db.dispatchEvent(machine,id,{kind:"Tick",payload:input,eventId:"tick"});
    const expected=Number(BigInt(units)/3n);
    assert.equal(valueAt(value,{input}),expected);
    assert.deepEqual(db.getState(id).state,{tag:"Kept",value:expected});
  }
});

test("equal integer results still need valid payloads and safe intermediates",async t=>{
  const {rows:[row],amend}=await trial(t,adjustment);
  const payload=["field","input.adjustment.#Some","number"];
  const present=["field","input.adjustment.#isSome","boolean"];
  const units=["field","input.units","number"];
  function add(expr) {
    return amend(row,cells=>{
      const [{value}]=cells.find(c=>c.to==="Kept").values;
      value.formula=["+",value.formula,expr];
    });
  }
  // Each of these additions is zero on mathematical integers.
  const missing=["-",payload,payload];
  const unsafe=["-",["-",["+",units,1],1],units];
  for (const extra of [missing,unsafe,["ite",present,0,missing]])
    assert.throws(()=>add(extra),/Incomplete or conflicting/);
  add(["ite",present,missing,0]);
  add(["ite",["<",units,max],unsafe,0]);
  assert.throws(()=>add(["/",units,0]),/decision formula/);
  assert.throws(()=>add(["+",present,1]),/decision formula/);
  assert.throws(()=>add(["+",["field","input.units","string"],1]),/decision formula/);
});

test("a possible overflow preserves the unknown assignment and the real rollback",async t=>{
  const {rows:[row],db,machine}=await trial(t,adjustment.replace("t.units / 3","(t.units + 1) - 1"));
  const keep=row.claim.cells.find(c=>c.to==="Kept");
  assert.deepEqual(keep.unknown,["saved"]);
  const tick=units=>db.dispatchEvent(machine,"one",{kind:"Tick",eventId:"tick",
    payload:{units,open:true,adjustment:{tag:"None"}}});
  db.createInstance(machine,"one",{});
  assert.throws(()=>tick(max),ArithmeticError);
  assert.equal(db.getState("one").state.tag,"Counting");
  tick(max-1);
  assert.equal(db.getState("one").state.value,max-1);
});

test("the first and second signatures save and queue the exact cut length",async t=>{
  for (const [source,delta] of [[air,0],[air.replaceAll("length: stop - start","length: stop - start + 1"),1]]) {
    const {rows,amend,db,machine}=await trial(t,source);
    const signs=rows.filter(r=>r.event==="Sign");
    assert.deepEqual(signs.map(r=>r.state),["Open","Signed"]);
    let n=0;
    for (const row of signs) {
      const c=row.claim.cells.find(c=>c.queue);
      assert.deepEqual(c.unknown,[]);
      const saved=c.values.find(v=>v.field==="saved.length").value;
      const sent=c.values.find(v=>v.field==="sent.cut.length").value;
      assert.ok(saved.formula);
      assert.deepEqual(sent,saved);
      if (!delta) assert.equal(valueText(sent,"Nat"),"start.stop − start.start");
      assert.throws(()=>amend(row,cells=>{
        const other=cells.find(c=>c.queue).values.find(v=>v.field==="sent.cut.length").value;
        other.formula=["+",other.formula,1];
      }),/Incomplete or conflicting/);
      for (const begin of [0,1,100,85000]) for (const seconds of [1,2,123,1398]) {
        const id="desk"+(++n),live=row.state==="Signed";
        const start={cue:"song",reel:"one",producer:"editor",start:begin,stop:begin+seconds,budget:seconds+2,live};
        db.createInstance(machine,id,start);
        const sign=dj=>db.dispatchEvent(machine,id,{kind:"Sign",payload:{dj},eventId:dj});
        if (live) sign("first");
        assert.equal(db.getState(id).state.tag,row.state);
        sign("host");
        const [req]=db.claimPendingOutbox(id,1,machine.protocol.command);
        assert.equal(db.getState(id).state.value.length,seconds+delta);
        assert.equal(req.payload.cut.length,seconds+delta);
        assert.equal(valueAt(sent,{start}),seconds+delta);
      }
    }
  }
});

test("a different cut length in the database defeats the whole account",async t=>{
  const {file}=fixture(t,air),{digest}=inductionPlan(gamma,file);
  const original=SqliteGammaStore.prototype.dispatchEvent;
  let changed=0;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(machine,id,...rest){
    const result=original.call(this,machine,id,...rest);
    changed+=this.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.cut.length',"+
      "json_extract(payload_json,'$.cut.length')+1) WHERE kind='Playout.add'").run().changes;
    return result;
  });
  const report=await eventRules(gamma,file,digest);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRules(report,digest),[]);
});

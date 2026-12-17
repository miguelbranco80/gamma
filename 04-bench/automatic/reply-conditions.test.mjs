// The expected screens are computed independently from the public brief.
// Also drive each receipt and both orders of finish through the real store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { matchesCondition } from "../../compiler/bin/model/reply-conditions.mjs";
import { checkedTables, replyTables } from "../../compiler/bin/model/reply-table-run.mjs";
import { tableLines } from "../../compiler/bin/model/reply-table-text.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const source=name=>readFileSync(join(import.meta.dirname,name),"utf8");
const pickup=source("../auto-holdout/field/pickup/app.gamma");
const timing=source("timing/safe.gamma");
const solve=script=>execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);

async function examine(t,text) {
  const {dir,file}=fixture(t,text);
  const plan=inductionPlan(gamma,file);
  const report=await replyTables(gamma,file,plan.digest,plan,dir);
  assert.equal(report.status,"analyzed",report.error);
  const claims=checkedTables(JSON.parse(JSON.stringify(report)),plan.digest);
  const scripts=report.rows.map(row=>{
    assert.equal(row.status,"proved",row.reason);
    const script=readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(script),row.proof.digest);
    const answers=solve(script);
    assert.deepEqual(answers,row.proof.expected);
    assert.equal(answers.at(-1),"unsat");
    return script;
  });
  assert.equal(claims.length,scripts.length);
  const p=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"separate",nowMs:()=>17});
  t.after(()=>store.close());
  const start=(id,init)=>{
    const {machine:m}=p;
    store.createInstance(m,id,init);
    const state=()=>store.getState(id).state;
    const claim=()=>store.claimPendingOutbox(id,17,m.protocol.command);
    function step(event) {
      const from=state();
      assert(store.dispatchEvent(m,id,event).accepted);
      return {from,shown:p.views.v1(state())};
    }
    function answer({kind,attemptId,claimGen},tag,payload,want) {
      const event={kind:kind+"::"+tag,attemptId,claimGen,...(payload!==undefined && {payload})};
      const {from,shown}=step(event);
      const row=claims.find(r=>r.state===from.tag && r.operation===kind);
      const {cells}=row.entries.find(r=>r.event===event.kind);
      const found=cells.filter(c=>!c.condition || matchesCondition(c.condition,
        {input:payload,start:init,saved:from.value,now:17}));
      assert.equal(found.length,1);
      assert.equal(found[0].value,want);
      assert.equal(shown[row.field.to[0]],want);
    }
    return {answer,step,claim};
  };
  return {start,report,plan,scripts,text:tableLines(report,plan.digest).join("\n")};
}

test("each field of the saved slot, both direct and recovered receipts, and one missed check",async t=>{
  const init={parcel:"P1",station:"St"};
  const slot={...init,bay:"B",lease:"L"};
  const skip="proof.slot.parcel == slot.parcel && proof.slot.station == slot.station && proof.slot.bay == slot.bay";
  for (const omitted of [false,true]) {
    const {start,text}=await examine(t,omitted ? pickup.replace("proof.slot == slot",skip) : pickup);
    assert.equal(text.includes("input.slot.lease = saved.lease"),!omitted);
    assert.match(text,/input\.parcel = start\.parcel/);
    for (let bits=0;bits<16;bits++) {
      const candidate={parcel:bits&1 ? "P2" : "P1",station:bits&2 ? "St2" : "St",bay:bits&4 ? "" : "B",lease:bits&8 ? "" : "L"};
      const run=start("assign-"+bits,init);
      run.answer(run.claim()[0],"Assigned",candidate,bits ? "Ask staff" : "Scan");
    }
    for (let bits=0;bits<32;bits++) for (const lookup of [false,true]) {
      const run=start(JSON.stringify([bits,lookup]),init);
      run.answer(run.claim()[0],"Assigned",slot,"Scan");
      run.step({kind:"Scan",payload:{bay:"B"}});
      if (lookup) run.answer(run.claim()[0],"TimedOut",undefined,"Working");
      const proof={slot:{...slot},slip:bits&16 ? "" : "slip"};
      for (const [i,key] of ["parcel","station","bay","lease"].entries())
        if (bits&(1<<i)) proof.slot[key]+="-other";
      const accepted=bits===0 || (omitted && bits===8);
      run.answer(run.claim()[0],lookup?"Found":"Released",proof,accepted?"Opened":"Ask staff");
    }
  }
});

test("each lane can reply first, win, lose or tie and the table distinguishes all four",async t=>{
  const times=[1,2,3,9,86399999,86400000];
  for (const reversed of [false,true]) {
    const {start,text}=await examine(t,reversed ? timing.replace("a < b","a > b") : timing);
    assert.match(text,/input = saved\.time/);
    assert.match(text,/saved\.hasLeft=false/);
    for (const l of times) for (const r of times) for (const rightFirst of [false,true]) {
      const run=start(JSON.stringify([l,r,rightFirst]),{heat:"final"});
      const calls=run.claim().map(c=>[c,c.kind.endsWith(".left") ? l : r]);
      if (rightFirst) calls.reverse();
      assert.equal(calls[0][0].kind,"TimerDesk.read."+(rightFirst?"right":"left"));
      run.answer(calls[0][0],"Clocked",calls[0][1],"Pending");
      const first=reversed ? l>r : l<r;
      run.answer(calls[1][0],"Clocked",calls[1][1],l===r?"Tie":first?"Lane 1":"Lane 2");
    }
  }
});

test("losing one equality in the final proof admits a contradictory destination",async t=>{
  const {report,scripts,plan}=await examine(t,pickup);
  const i=report.rows.findIndex(r=>r.operation==="Locker.release");
  const {vars}=plan.handlers.find(h=>h.event==="Locker.release::Released");
  const s=scripts[i], cut=s.indexOf("; Any uncovered");
  const term="(= "+vars["input.slot.lease"]+" "+vars["saved.lease"]+")";
  assert(cut>0 && s.slice(cut).includes(term));
  assert.equal(solve(s.slice(0,cut)+s.slice(cut).replaceAll(term,"true")).at(-1),"sat");
  const {cells}=report.rows[i].claim.entries.find(e=>e.event.endsWith("::Released"));
  assert(!matchesCondition(cells[1].condition,{input:{},saved:{}}));
  cells[0].condition.all.pop();
  assert(!checkedTables(report,plan.digest).some(r=>r.operation==="Locker.release"));
});

// Manual campaign. All Boolean updates of a saved bit given a caller bit,
// with either saved value eligible for release. Requires a local build,
// Node 24, TLC and Z3. --observe records earlier search misses as well.
// --clock also requires the decision-changing edit at 0 and reply at 1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { ContractError, SqliteGammaStore } from "../../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"live-matrix-"));
const observe=process.argv.includes("--observe"),clock=process.argv.includes("--clock");
const bits=[false,true],paths=[[],...bits.map(x=>[x]),...bits.flatMap(x=>bits.map(y=>[x,y]))];

function program(mask,allowed) {
  const terms=["manual == false && bit == false","manual == false && bit",
    "manual && bit == false","manual && bit"];
  const update=terms.filter((_,i)=>mask&(1<<i)).map(s=>"("+s+")").join(" || ")||"false";
  const selection=clock?"(now == 0 && ("+update+")) || (now != 0 && manual)":update;
  return `module Clearance
version 1
type Door = Nat where self > 0 && self <= 2
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
event { Edit(Bool) }
states v1 { Pending(Bool) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(selected: Bool) => {
    if selected { send Desk.check(${allowed?"requested":"2"}, timeout: 1s) enter Pending(selected) }
    else { send Desk.check(${allowed?"2":"requested"}, timeout: 1s) enter Pending(selected) }
  }
  state Pending(manual) {
    on Edit(bit) => stay Pending(${selection})
    on Desk.check::Released(actual) => {
      if (manual == ${allowed}) && actual != requested${clock?" && now == 1":""} { enter Open } else { enter Locked }
    }
    on Desk.check::TimedOut => enter Locked
  }
}
contract {
  enforce same_door on Desk.check::Released(door, actual) => actual == door
  witness opens: in Open
}
`;
}

const next=(mask,old,bit)=>!!((mask>>(2*Number(old)+Number(bit)))%2);
async function samples(file,mask,allowed) {
  const {bindings:{clearanceMachine:m}}=await compile(gamma,file);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"sample",nowMs:()=>now});
  const counts={runs:0,open:0,locked:0,denied:0};
  try {
    for (const selected of bits) for (const requested of [1,2]) for (const path of paths) for (const value of [1,2,null]) {
      const id=String(++counts.runs),door=selected===allowed?requested:2;
      if (clock) now=0;
      db.createInstance(m,id,{selected,requested});
      const [cmd]=db.claimPendingOutbox(id,now,m.protocol.command);
      assert.equal(cmd.payload.door,door);
      let saved=selected;
      for (const bit of path) {
        saved=next(mask,saved,bit);
        const edit=db.dispatchEvent(m,id,{kind:"Edit",payload:bit});
        assert.deepEqual(edit.state,{tag:"Pending",value:saved});
      }
      assert.ok(db.ownsClaim(cmd));
      const {attemptId,claimGen}=cmd;
      if (value===null) now+=1000;
      else if (clock) now=1;
      const event=value===null ? {kind:"Desk.check::TimedOut",attemptId,claimGen} :
        {kind:"Desk.check::Released",attemptId,claimGen,payload:value};
      if (value!==null && value!==door) {
        assert.throws(()=>db.dispatchEvent(m,id,event),ContractError);
        assert.ok(db.ownsClaim(cmd));
        counts.denied++;
        continue;
      }
      const open=value!==null && value!==requested && saved===allowed;
      const step=db.dispatchEvent(m,id,event);
      assert.equal(step.accepted,true);
      assert.equal(step.state.tag,open?"Open":"Locked");
      counts[open?"open":"locked"]++;
    }
    return counts;
  } finally { db.close(); }
}

const rows=[];
try {
  for (const allowed of bits) for (let mask=0;mask<16;mask++) {
    const file=join(dir,"case.gamma");
    writeFileSync(file,program(mask,allowed));
    // Starting in the allowed value issued the requested door. The other
    // value can enter the allowed branch iff some caller bit crosses over.
    const possible=bits.some(input=>next(mask,!allowed,input)===allowed);
    const counts=await samples(file,mask,allowed);
    assert.equal(counts.open>0,possible);
    const run=spawnSync(gamma,["verify",file,"--require","Example_opens","--json"],{encoding:"utf8",timeout:30000});
    assert.ifError(run.error);
    const report=JSON.parse(run.stdout),w=report.witnesses?.[0];
    assert.equal(w?.modelStatus,"reached",JSON.stringify(report.diagnostics));
    const result=report.diagnostics[0]?.code??w.execution.status;
    assert.equal(run.status,result.startsWith("E")?1:0);
    if (result==="E0827") assert.equal(possible,false);
    else if (result==="E0828") assert.ok(observe,"Search did not settle "+JSON.stringify({allowed,mask}));
    else {
      assert.equal(possible,true);
      assert.ok(["replayed","other-execution"].includes(result));
      const {inputs,proof}=w.execution;
      assert.equal(proof.holds,true);
      assert.equal(inputs[0].init.requested,1);
      assert.equal(inputs[0].init.selected,!allowed);
      const answer=inputs.at(-1).event;
      assert.deepEqual(answer,{kind:"Desk.check::Released",attemptId:1,claimGen:1,payload:2});
      if (clock) assert.equal(inputs.at(-1).atMs,1);
      const saved=inputs.slice(1,-1).reduce((s,step)=>clock && step.atMs!==0 ?
        s:next(mask,s,step.event.payload),!allowed);
      assert.equal(saved,allowed);
    }
    rows.push({allowed,mask,possible,...counts,result});
  }
  console.table(rows);
  console.log(Object.fromEntries(["runs","denied","locked","open"].map(k=>[k,rows.reduce((sum,r)=>sum+r[k],0)])));
  console.log(Object.fromEntries([...Map.groupBy(rows,r=>r.result+" "+(r.possible?"possible":"impossible"))]
    .map(([k,rs])=>[k,rs.length])));
} finally { rmSync(dir,{recursive:true,force:true}); }

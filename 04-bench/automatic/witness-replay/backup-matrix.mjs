// Manual campaign. The next selection comes from a backup. Try every
// function of the two stored bits for the next backup. --observe accepts
// unresolved cases on earlier builds. --both also flips the eligible bit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { ContractError, SqliteGammaStore } from "../../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"backup-matrix-"));
const observe=process.argv.includes("--observe"),bits=[false,true];
const file=join(dir,"case.gamma");

function program(mask,invert,allow) {
  const terms=["p.pick == false && p.copy == false","p.pick == false && p.copy",
    "p.pick && p.copy == false","p.pick && p.copy"];
  const backup=terms.filter((_,i)=>mask&(1<<i)).map(s=>"("+s+")").join(" || ")||"false";
  const init="Pair { pick:choice, copy:choice == "+!invert+" }";
  return `module Clearance
version 1
type Door = Nat where self > 0 && self <= 2
type Pair { pick: Bool, copy: Bool }
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
event { Edit }
states v1 { Pending(Pair) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(choice: Bool) => {
    if choice == ${allow} { send Desk.check(requested, timeout: 1s) enter Pending(${init}) }
    else { send Desk.check(2, timeout: 1s) enter Pending(${init}) }
  }
  state Pending(p) {
    on Edit => stay Pending(Pair { pick: p.copy == ${!invert}, copy: ${backup} })
    on Desk.check::Released(actual) => {
      if p.pick == ${allow} && actual != requested { enter Open } else { enter Locked }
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

const counts={runs:0,open:0,locked:0,denied:0};
async function samples(mask,invert,allow) {
  const {bindings:{clearanceMachine:m}}=await compile(gamma,file);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>now});
  const previous=counts.open;
  try {
    for (const choice of bits) for (const requested of [1,2]) for (const n of [0,1,2,3,4]) for (const payload of [1,2,null]) {
      const id=String(++counts.runs),door=choice===allow?requested:2;
      db.createInstance(m,id,{choice,requested});
      const [cmd]=db.claimPendingOutbox(id,now,m.protocol.command);
      assert.equal(cmd.payload.door,door);
      let pick=choice,copy=choice!==invert;
      for (let i=0;i<n;i++) {
        [pick,copy]=[copy!==invert,!!(mask&(1<<(2*Number(pick)+Number(copy))))];
        const step=db.dispatchEvent(m,id,{kind:"Edit"});
        assert.deepEqual(step.state,{tag:"Pending",value:{pick,copy}});
      }
      const {attemptId,claimGen}=cmd;
      if (payload===null) now+=1000;
      const answer=payload===null ? {kind:"Desk.check::TimedOut",attemptId,claimGen} :
        {kind:"Desk.check::Released",attemptId,claimGen,payload};
      if (payload!==null && payload!==door) {
        assert.throws(()=>db.dispatchEvent(m,id,answer),ContractError);
        assert.ok(db.ownsClaim(cmd));
        counts.denied++;
        continue;
      }
      const open=payload!==null && payload!==requested && pick===allow;
      const step=db.dispatchEvent(m,id,answer);
      assert.ok(step.accepted);
      assert.equal(step.state.tag,open?"Open":"Locked");
      counts[open?"open":"locked"]++;
    }
  } finally { db.close(); }
  // An admitted wrong door always starts with !allow. The first edit
  // keeps that selection. If the backup flips, edit two can open.
  // Otherwise both fields have returned to their initial value.
  const pick=!allow,copy=pick!==invert;
  const index=(pick?2:0)+(copy?1:0);
  const possible=Boolean(mask&(1<<index))!==copy;
  assert.equal(counts.open>previous,possible);
  return possible;
}

const rows=[];
try {
  for (const allow of process.argv.includes("--both")?bits:[true]) for (const invert of bits) for (let mask=0;mask<16;mask++) {
    writeFileSync(file,program(mask,invert,allow));
    const possible=await samples(mask,invert,allow);
    const run=spawnSync(gamma,["verify",file,"--require","Example_opens","--json"],{encoding:"utf8",timeout:30000});
    assert.ifError(run.error);
    const report=JSON.parse(run.stdout),w=report.witnesses?.[0];
    assert.equal(w?.modelStatus,"reached",JSON.stringify(report.diagnostics));
    const result=report.diagnostics[0]?.code??w.execution.status;
    assert.equal(run.status,result.startsWith("E")?1:0);
    if (result==="E0827") assert.equal(possible,false);
    else if (result==="E0828") assert.ok(observe,"Unresolved "+JSON.stringify({allow,invert,mask}));
    else {
      assert.equal(possible,true);
      assert.equal(result,"other-execution");
      const {inputs,proof}=w.execution;
      assert.ok(proof.holds);
      assert.ok(inputs.filter(i=>i.event?.kind==="Edit").length>=2);
      assert.deepEqual(inputs[0].init,{requested:1,choice:!allow});
      assert.deepEqual(inputs.at(-1).event,{kind:"Desk.check::Released",attemptId:1,claimGen:1,payload:2});
    }
    rows.push({allow,invert,mask,possible,result});
  }
  console.table(rows);
  console.log(counts);
  console.log(Object.fromEntries([...Map.groupBy(rows,r=>r.result+" "+(r.possible?"possible":"impossible"))]
    .map(([k,rs])=>[k,rs.length])));
} finally { rmSync(dir,{recursive:true,force:true}); }

// Manual control. Run with Node 24, a built compiler, TLC and Z3.
// --observe also records older compilers' misses and open exclusions.
// One bit per branch chooses which calls carry door 3. A second mask
// chooses which branches may open on a reply about another door.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { ContractError, SqliteGammaStore } from "../../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"door-matrix-"));
const observe=process.argv.includes("--observe");
const rows=[];
function program(saved,sends,allows) {
  const call=bit=>`send Desk.check(${sends&bit?"3":"requested"}, timeout: 1s) enter Pending${saved?"(manual)":""}`;
  const bit=saved?"selected":"manual";
  const guard=["",bit+" == false",bit,"true"][allows];
  return `module Clearance
version 1
type Door = Nat where self > 0 && self <= 3
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
states v1 { Pending${saved?"(Bool)":""} terminal Open terminal Locked }
machine Clearance(requested: Door${saved?"":", manual: Bool"}) uses Desk {
  init(${saved?"manual: Bool":""}) => {
    if manual { ${call(2)} } else { ${call(1)} }
  }
  state Pending${saved?"(selected)":""} {
    on Desk.check::Released(actual) => {
      if (${guard}) && actual != requested { enter Open } else { enter Locked }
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

async function cases(file,sends,allows) {
  const {bindings:{clearanceMachine:m}}=await compile(gamma,file);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"wire",nowMs:()=>now});
  const counts={histories:0,denied:0,open:0,locked:0};
  try {
    for (const manual of [false,true]) for (const requested of [1,2,3]) for (const answer of [1,2,3,null]) {
      const id=String(++counts.histories);
      db.createInstance(m,id,{manual,requested});
      const [cmd]=db.claimPendingOutbox(id,now,m.protocol.command);
      const door=(sends>>Number(manual))%2 ? 3 : requested;
      assert.equal(cmd.payload.door,door);
      const {attemptId,claimGen}=cmd;
      if (answer===null) now+=1000;
      const event=answer===null ? {kind:"Desk.check::TimedOut",attemptId,claimGen} :
        {kind:"Desk.check::Released",attemptId,claimGen,payload:answer};
      if (answer!==null && answer!==door) {
        assert.throws(()=>db.dispatchEvent(m,id,event),ContractError);
        assert.ok(db.ownsClaim(cmd));
        counts.denied++;
        continue;
      }
      const open=answer!==null && answer!==requested && (allows>>Number(manual))%2;
      const result=db.dispatchEvent(m,id,event);
      assert.equal(result.accepted,true);
      assert.equal(result.state.tag,open?"Open":"Locked");
      counts[open?"open":"locked"]++;
    }
    return counts;
  } finally { db.close(); }
}

try {
  for (const saved of [false,true]) for (const sends of [0,1,2,3]) for (const allows of [1,2,3]) {
    const file=join(dir,"permit.gamma");
    writeFileSync(file,program(saved,sends,allows));
    const counts=await cases(file,sends,allows);
    assert.equal(counts.open>0,!!(sends&allows));
    const run=spawnSync(gamma,["verify",file,"--require","Example_opens","--json"],{encoding:"utf8",timeout:30000});
    assert.ifError(run.error);
    const report=JSON.parse(run.stdout),w=report.witnesses?.[0];
    assert.equal(w?.modelStatus,"reached",JSON.stringify(report.diagnostics));
    const result=report.diagnostics[0]?.code ?? w.execution.status;
    if (result==="replayed") {
      assert.equal(run.status,0);
      assert.ok(counts.open);
      const [start,reply]=w.execution.inputs;
      assert.equal(w.execution.proof.holds,true);
      assert.equal(w.execution.observed.state,"Open");
      assert.equal(reply.event.payload,3);
      assert.notEqual(start.init.requested,3);
      assert.ok((sends & allows) & (start.init.manual ? 2 : 1));
    } else {
      assert.equal(run.status,1);
      if (result==="E0827") assert.equal(counts.open,0);
      else {
        assert.equal(result,"E0828");
        assert.ok(observe,"The matrix left a witness unconfirmed");
      }
    }
    rows.push({saved,sends,allows,...counts,result,proposed:w.execution?.admission?.explored.satisfiable});
  }
  console.table(rows);
  console.log(Object.fromEntries(["histories","denied","locked","open"].map(k=>[k,rows.reduce((s,r)=>s+r[k],0)])));
  console.log(Object.fromEntries([...Map.groupBy(rows,r=>r.result+" "+(r.open?"possible":"impossible"))]
    .map(([k,rs])=>[k,rs.length])));
} finally { rmSync(dir,{recursive:true,force:true}); }

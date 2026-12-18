// The first n edits fill a shift register. Only the late mutation lets
// the final bit affect eligibility. Use --observe to count earlier misses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"cascade-matrix-"));
const observe=process.argv.includes("--observe");

function program(n,mode) {
  const extras=Array.from({length:n},(_,i)=>"stage"+(i+1));
  const fields=["manual","copy","backup",...extras];
  const saved="Selection { "+fields.map(k=>k+":"+(mode==="initial"&&k==="backup"?"true":"manual")).join(", ")+" }";
  const change=["manual:p.copy || p.backup"+(mode==="late"?" || "+(n?"p."+extras.at(-1):"true"):""),
    ...extras.map((k,i)=>k+":"+(i?"p."+extras[i-1]:"true"))];
  return `module Clearance
version 1
type Door = Nat where self > 0 && self <= 2
type Selection { ${fields.map(k=>k+":Bool").join(", ")} }
event { Edit }
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
states v1 { Pending(Selection) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(manual: Bool) => {
    if manual { send Desk.check(requested, timeout: 1s) enter Pending(${saved}) }
    else { send Desk.check(2, timeout: 1s) enter Pending(${saved}) }
  }
  state Pending(p) {
    on Edit => stay Pending(p with { ${change.join(", ")} })
    on Desk.check::Released(actual) => {
      if p.manual && actual != requested { enter Open } else { enter Locked }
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

async function samples(file,n,mode) {
  const {bindings:{clearanceMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"cascade",nowMs:()=>0});
  let opened=0,tries=0;
  try {
    for(const manual of [false,true]) for (const requested of [1,2]) for(let count=0;count<=7;count++) {
      const id=String(++tries);
      db.createInstance(m,id,{manual,requested});
      const [{attemptId,claimGen}]=db.claimPendingOutbox(id,0,m.protocol.command);
      for(let t=1;t<=count;t++) db.dispatchEvent(m,id,{kind:"Edit"});
      const step=db.dispatchEvent(m,id,{kind:"Desk.check::Released",attemptId,claimGen,payload:manual?requested:2});
      const open=!manual&&requested===1&&(mode==="initial"&&count>0 || mode==="late"&&count>n);
      if(open) opened++;
      assert.equal(step.state.tag,open?"Open":"Locked");
    }
  } finally {db.close();}
  return {tries,opened};
}

const rows=[];
try {
  for (let n=0;n<=5;n++) for (const mode of ["safe","initial","late"]) {
    const out=join(dir,mode+"-"+n), file=out+".gamma";
    writeFileSync(file,program(n,mode));
    const {tries,opened}=await samples(file,n,mode);
    const run=spawnSync(gamma,["verify",file,"--require","Example_opens","--json","--out",out],
      {encoding:"utf8",timeout:30000});
    assert.ifError(run.error);
    const report=JSON.parse(run.stdout),w=report.witnesses?.[0];
    assert.equal(w?.modelStatus,"reached",JSON.stringify(report.diagnostics));
    const answer=report.diagnostics[0]?.code??w.execution.status;
    assert.equal(run.status,answer.startsWith("E")?1:0);
    const proof=join(out,"witness-states.json");
    const row=existsSync(proof)?JSON.parse(readFileSync(proof)).admissions?.sites?.[0]?.live?.blocked?.[0]:undefined;
    if (answer==="E0827") assert.equal(opened,0);
    else if (answer==="E0828") assert.ok(observe,"Unresolved "+JSON.stringify({n,mode}));
    else {
      assert.ok(w.execution.proof.holds && opened>0);
      const {inputs}=w.execution;
      assert.deepEqual(inputs[0].init,{manual:false,requested:1});
      assert.ok(inputs.filter(i=>i.event?.kind==="Edit").length>=(mode==="late"?n+1:1));
      assert.deepEqual(inputs.at(-1).event,{kind:"Desk.check::Released",attemptId:1,claimGen:1,payload:2});
    }
    rows.push({n,mode,tries,opened,answer,rounds:row?.pruningRounds,facts:row?.supportingFacts?.length});
  }
  console.table(rows);
  console.log({histories:rows.reduce((sum,r)=>sum+r.tries,0),
    ...Object.fromEntries([...Map.groupBy(rows,r=>r.answer)].map(([k,v])=>[k,v.length]))});
} finally { rmSync(dir,{recursive:true,force:true}); }

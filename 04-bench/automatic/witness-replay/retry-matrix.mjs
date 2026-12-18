// Manual campaign. The selection bit and the currently saved door
// determine the next saved door. Vary where that update happens.
// --observe accepts unresolved examples on an earlier compiler.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { ContractError, SqliteGammaStore } from "../../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"retry-matrix-"));
const observe=process.argv.includes("--observe");

function program(mask,late) {
  const bits=["p.manual == false && p.original == 1","p.manual == false && p.original == 2",
    "p.manual && p.original == 1","p.manual && p.original == 2"];
  const two=bits.filter((_,i)=>mask&(1<<i)).map(s=>"("+s+")").join(" || ");
  const issue="send Desk.check(p.original, timeout: 1s) ";
  const write=n=>(late?issue+"enter":"stay")+" Pending(p with { original:"+n+" })";
  const change=mask===0?write(1):mask===15?write(2):"if "+two+" { "+write(2)+" } else { "+write(1)+" }";
  return `module Clearance
version 1
type Door = Nat where self > 0 && self <= 2
type Selection { manual: Bool, original: Door }
event { Edit }
external Desk { send readonly check(door: Door, timeout: Duration) -> Released(Door) | TimedOut }
states v1 { Pending(Selection) terminal Open terminal Locked }
machine Clearance(requested: Door) uses Desk {
  init(manual: Bool) => {
    if manual { send Desk.check(requested, timeout: 1s) enter Pending(Selection { manual:true, original:requested }) }
    else { send Desk.check(2, timeout: 1s) enter Pending(Selection { manual:false, original:2 }) }
  }
  state Pending(p) {
    on Edit => { ${late?"stay Pending(p)":change} }
    on Desk.check::Released(actual) => {
      if p.manual && actual != requested { enter Open } else { enter Locked }
    }
    on Desk.check::TimedOut => { ${late?change:issue+"enter Pending(p)"} }
  }
}
contract {
  enforce same_door on Desk.check::Released(door, actual) => actual == door
  witness opens: in Open
}
`;
}

async function samples(file,mask,late) {
  const {bindings:{clearanceMachine:m}}=await compile(gamma,file);
  let now=0,runs=0,opened=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"retries",nowMs:()=>now});
  try {
    for (const manual of [false,true]) for (const requested of [1,2])
      for (const edit of [false,true]) for (let lost=0;lost<=3;lost++) {
        const id=String(++runs);
        let door=manual?requested:2, saved=door;
        const next=()=>mask&(1<<(2*Number(manual)+saved-1))?2:1;
        db.createInstance(m,id,{manual,requested});
        if (edit) {
          db.dispatchEvent(m,id,{kind:"Edit"});
          if (!late) saved=next();
        }
        for (let i=0;i<=lost;i++) {
          const [cmd]=db.claimPendingOutbox(id,now,m.protocol.command);
          const {attemptId,claimGen}=cmd;
          assert.deepEqual([attemptId,cmd.payload.door],[i+1,door]);
          if (i<lost) {
            now+=1000;
            db.dispatchEvent(m,id,{kind:"Desk.check::TimedOut",attemptId,claimGen});
            door=saved;
            if (late) saved=next();
          } else {
            const release=payload=>db.dispatchEvent(m,id,{kind:"Desk.check::Released",attemptId,claimGen,payload});
            assert.throws(()=>release(3-door),ContractError);
            assert.ok(db.ownsClaim(cmd));
            const open=manual && door!==requested;
            assert.equal(release(door).state.tag,open?"Open":"Locked");
            if (open) opened++;
          }
        }
      }
  } finally { db.close(); }
  // For manual selections the table must preserve both 1 and 2.
  // A changed door can be issued at the very next retry.
  const possible=(mask&12)!==8;
  assert.equal(opened>0,possible);
  return {runs,opened,possible};
}

const rows=[];
try {
  for (const late of [false,true]) for (let mask=0;mask<16;mask++) {
    const file=join(dir,"retry.gamma");
    writeFileSync(file,program(mask,late));
    const oracle=await samples(file,mask,late);
    const run=spawnSync(gamma,["verify",file,"--require","Example_opens","--json"],{encoding:"utf8",timeout:30000});
    assert.ifError(run.error);
    const report=JSON.parse(run.stdout),w=report.witnesses?.[0];
    assert.equal(w?.modelStatus,"reached",JSON.stringify(report.diagnostics));
    const answer=report.diagnostics[0]?.code??w.execution.status;
    assert.equal(run.status,answer.startsWith("E")?1:0);
    if (answer==="E0827") assert.equal(oracle.possible,false);
    else if (answer==="E0828") assert.ok(observe,"Unresolved "+JSON.stringify({mask,late}));
    else {
      assert.ok(w.execution.proof.holds && oracle.possible);
      const {inputs}=w.execution,end=inputs.at(-1).event;
      assert.equal(inputs[0].init.manual,true);
      assert.equal(end.kind,"Desk.check::Released");
      assert.ok(end.attemptId>=(late?3:2));
      assert.notEqual(end.payload,inputs[0].init.requested);
    }
    rows.push({late,mask,...oracle,answer});
  }
  console.table(rows);
  console.log({histories:rows.reduce((sum,r)=>sum+r.runs,0),
    ...Object.fromEntries([...Map.groupBy(rows,r=>r.answer)].map(([k,v])=>[k,v.length]))});
} finally { rmSync(dir,{recursive:true,force:true}); }

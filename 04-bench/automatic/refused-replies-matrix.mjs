// Every subset of the three ordinary answers for each of two possible
// requests. Use two different relationships between context and body.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { ContractError,SqliteGammaStore } from "../../runtime/src/index.ts";
import { guardsAtSource } from "../../compiler/bin/model/guard-at-source.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";

const bin=process.env.GAMMA??resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"gamma-refused-"));
const totals={programs:0,starts:0,ordinary:0,accepted:0,rejected:0,timeouts:0,
  one:0,both:0,openGuards:0,proofs:0};
function source(mask,flip) {
  const formula=bits=>bits===0?"false":bits===1?"!value":bits===2?"value":"true";
  const check=(a,b)=>"(!slot && ("+a+")) || (slot && ("+b+"))";
  return `module Depot
version 1
external Desk { send readonly check(bin: Bool, timeout: Duration) -> Held(Bool) | Empty | TimedOut }
states v1 { Pending terminal Done }
machine Depot(requested: Bool) uses Desk {
  init() => {
    if requested { send Desk.check(${!flip},timeout: 1s) enter Pending }
    else { send Desk.check(${flip},timeout: 1s) enter Pending }
  }
  state Pending {
    on Desk.check::Held(n) => enter Done
    on Desk.check::{Empty | TimedOut} => enter Done
  }
}
contract {
  enforce held on Desk.check::Held(slot,value) =>
    requested ${flip?"!=":"=="} slot && (${check(formula(mask&3),formula((mask>>3)&3))})
  enforce empty on Desk.check::Empty(slot) => ${check(!!(mask&4),!!(mask&32))}
}`;
}

try {
  for (const flip of [false,true]) for (let mask=0;mask<64;mask++) {
    const out=join(dir,String(++totals.programs)),file=join(out,"desk.gamma");
    mkdirSync(out);writeFileSync(file,source(mask,flip));
    const p=await enforcedProgram(bin,file),{machine}=await enforcedProgram(bin,file,p);
    const result=await guardsAtSource(bin,file,{digest:p.info.digest,ignoredEnforcements:2},out);
    assert.equal(result.status,"analyzed",result.error);
    const rows=result.refusedReplies.examples,stuck=[];
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"probe",nowMs:()=>now});
    try {
      for (const requested of [true,false]) {
        const bin=requested!==flip;
        let possible=false;
        const replies=[{kind:"Held",payload:false},{kind:"Held",payload:true},{kind:"Empty"},{kind:"TimedOut"}];
        for (const [i,reply] of replies.entries()) {
          const id=String(++totals.starts);
          now=0;db.createInstance(machine,id,{requested});
          const [cmd]=db.claimPendingOutbox(id,now,machine.protocol.command);
          assert.deepEqual(cmd.payload,{bin});
          const deliver=()=>db.dispatchEvent(machine,id,{...reply,kind:cmd.kind+"::"+reply.kind,
            attemptId:cmd.attemptId,claimGen:cmd.claimGen});
          if (reply.kind==="TimedOut") {
            now+=cmd.timeoutMs;assert.equal(deliver().state.tag,"Done");totals.timeouts++;continue;
          }
          totals.ordinary++;
          if (mask&(1<<(i+(bin?3:0)))) {
            assert.equal(deliver().state.tag,"Done");possible=true;totals.accepted++;
          } else {
            assert.throws(deliver,ContractError);
            assert.equal(db.getState(id).state.tag,"Pending");
            assert.equal(db.db.prepare("SELECT status FROM outbox WHERE instance_id=?").get(id).status,"Dispatched");
            totals.rejected++;
          }
        }
        if (!possible) stuck.push(bin);
      }
    } finally {db.close();}
    assert.equal(rows.length,Number(stuck.length>0),JSON.stringify({flip,mask,result}));
    if (!rows.length) continue;
    totals[stuck.length===1?"one":"both"]++;
    if (result.checks.every(r=>r.status==="open")) totals.openGuards++;
    const [row]=rows;
    assert.ok(stuck.includes(row.call.payload.bin));
    assert.equal(row.context.requested!==flip,row.call.payload.bin);
    assert.deepEqual(row.replies.map(r=>r.answer.tag),["Held","Empty"]);
    assert.equal(row.timeout.state,"Done");
    for (const {proof} of row.replies) {
      assert.deepEqual(execFileSync("z3",[join(out,proof.file)],{encoding:"utf8"}).trim().split(/\s+/),["sat","unsat"]);
      totals.proofs++;
    }
  }
  console.log(totals);
} finally {rmSync(dir,{recursive:true,force:true});}

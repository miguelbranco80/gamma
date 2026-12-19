import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { admittedReplies } from "../../../compiler/bin/model/admitted-replies.mjs";
import { enforcedProgram } from "../../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../../compiler/bin/model/induction.mjs";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");

// A preloaded manifest starts one scan ahead. Required timestamps
// distinguish the two otherwise similar receipts. Only the preloaded
// branch sends an ID in the ordinary small input range.
function manifest(count,preloaded=false,extra="") {
  const scans=count-Number(preloaded);
  return `module Manifest
version 1
type ScanLog { count: Nat, next: Instant }
event { Scan(Nat) }
external Depot { send readonly load(batch: Nat, timeout: Duration) -> Loaded(Nat) | TimedOut }
states v1 { Loading(ScanLog) terminal Cleared terminal Hold }
machine Manifest(batch: Nat) uses Depot {
  init(packed: Bool) => {
    if packed {
      send Depot.load(batch + 6000, timeout: 1s)
      enter Loading(ScanLog { count:1, next:now + 1ms })
    } else {
      send Depot.load(batch + 2000000, timeout: 1s)
      enter Loading(ScanLog { count:0, next:now + 1ms })
    }
  }
  state Loading(log) {
    on Scan(number) => {
      if number == log.count + 1 && now == log.next {
        stay Loading(ScanLog { count:number, next:now + 1ms })
      } else { stay Loading(log) }
    }
    on Depot.load::Loaded(found) => {
      if log.count == ${count} && now == log.next && now == ${scans+1} && batch == 71${extra} {
        enter Cleared
      } else { enter Hold }
    }
    on Depot.load::TimedOut => enter Hold
  }
}
contract {
  enforce matching on Depot.load::Loaded(sent, received) => sent == received
  witness ready: in Cleared${scans?" && seen(Scan)":""}
}`;
}

function workspace(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-scan-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"manifest.gamma");
  return {file,run(source,expected=0) {
    writeFileSync(file,source);
    const r=spawnSync(gamma,["verify",file,"--json","--require","Example_ready"],{encoding:"utf8",timeout:45000});
    assert.ifError(r.error);
    const report=JSON.parse(r.stdout);
    assert.equal(r.status,expected,JSON.stringify(report.diagnostics));
    assert.deepEqual(report.diagnostics.map(d=>d.code),expected?["E0828"]:[]);
    return report.witnesses[0].execution;
  }};
}

test("a branch-specific send can constrain a refused example without altering the proof",async t=>{
  const {file,run}=workspace(t);
  // Three scans fit in six decisions. Branching exhausts the ordinary
  // per-goal path allowance before testing the required three increments.
  for (const n of [0,3,12,30]) {
    const e=run(manifest(n));
    assert.equal(e.status,n?"other-execution":"replayed");
    assert.deepEqual(e.inputs[0].init,{batch:71,packed:false});
    assert.equal(e.inputs.length,n+2);
    for (let i=1;i<=n;i++)
      assert.deepEqual(e.inputs[i],{atMs:i,event:{kind:"Scan",payload:i}});
    assert.deepEqual(e.inputs.at(-1),{atMs:n+1,event:{
      kind:"Depot.load::Loaded",payload:2000071,attemptId:1,claimGen:1}});
    assert.deepEqual(e.calls.map(c=>c.payload.batch),[2000071]);
    assert.equal(e.rows[0].status,"Settled");
    assert.equal(e.proof.holds,true);
    const {limits,explored,other,repeated,issued}=e.admission;
    const count=k=>[explored,other.explored,repeated?.explored,issued.explored].reduce((s,x)=>s+(x?.[k]??0),0);
    if (n===3) assert.ok(repeated.explored.assignments>0 && e.inputs.length<=limits.steps);
    assert.ok(issued.explored.declined && issued.explored.assignments);
    assert.ok(count("paths")<=limits.paths && count("assignments")<=limits.assignments);
    assert.ok(e.explored.admission<=limits.attempts && e.explored.sqlite<=e.bounds.sqlite);
  }
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest),bindings=new Map();
  const plain=admittedReplies(gamma,file,plan,p);
  assert.deepEqual(admittedReplies(gamma,file,plan,p,{bindings}),plain);
  assert.equal(bindings.size,1);

  const earlier=run(manifest(12,true));
  assert.equal(earlier.inputs.at(-1).event.payload,6071);
  assert.equal(earlier.admission.issued,undefined);
  const wrong=run(manifest(12,true," && found == 2000071"),1);
  assert.equal(wrong.status,"unreplayed");
  assert.equal(wrong.admission.issued.explored.satisfiable,0);
  assert.equal(wrong.explored.sqlite,0);
});

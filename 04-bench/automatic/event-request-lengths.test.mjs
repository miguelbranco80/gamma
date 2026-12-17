import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,createRunner,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRefusals} from "../../compiler/bin/model/event-refusal.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const gamma=join(import.meta.dirname,"../../compiler/bin/gamma");

async function pair(t,left,right,{conditional=false,reverse=false}={}) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-pair-")),file=join(dir,"pair.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sends=["send Box.left(e.item, timeout: 1s)","send Box.right(e.item, timeout: 1s)"];
  if (conditional) sends[1]="if let Some(n) = e.gate { "+sends[1]+" }";
  if (reverse) sends.reverse();
  writeFileSync(file,`module Pair
version 1
external Box {
  send readonly left(item: String, timeout: Duration) -> Done | TimedOut
  send readonly right(item: String, timeout: Duration) -> Done | TimedOut
}
event { Go { item: String${conditional?", gate: Option<String>":""} } }
states v1 { Ready Waiting terminal Done }
machine Pair(owner: String) uses Box {
  init() => enter Ready
  state Ready {
    on Go(e) => {
      ${sends.join("\n      ")}
      enter Waiting
    }
  }
  state Waiting {
    ignore Go
    on Box.left::Done => enter Done
    on Box.left::TimedOut => enter Done
    on Box.right::Done => enter Done
    on Box.right::TimedOut => enter Done
  }
}
contract {
  enforce left_ok on Box.left(x) => ${left}
  enforce right_ok on Box.right(y) => ${right}
}`);
  const {digest}=inductionPlan(gamma,file);
  const report=await eventRules(gamma,file,digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const [row]=report.singleExits;
  const {machine}=await enforcedProgram(gamma,file);
  function dispatch(owner,item,active=true) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"pair",nowMs:()=>0});
    try {
      const runner=createRunner(machine,db,{execSend:assert.fail});
      runner.create("pair",{owner});
      const payload={item};
      if (conditional) payload.gate=active ? {tag:"Some",value:"yes"} : {tag:"None"};
      let blocked;
      try { runner.dispatch("pair",{kind:"Go",eventId:"go",payload}); }
      catch (e) { assert.ok(e instanceof ContractError); blocked=e.message; }
      const rows=db.db.prepare("SELECT kind,payload_json FROM outbox ORDER BY attempt_id").all();
      for (const r of rows) assert.deepEqual(JSON.parse(r.payload_json),{item});
      assert.equal(runner.getState("pair").state.tag,blocked ? "Ready" : "Waiting");
      if (blocked) assert.equal(rows.length,0);
      return blocked??rows.map(r=>r.kind);
    } finally {db.close();}
  }
  function conflict() {
    assert.equal(row.status,"conflict",row.reason);
    const [{refusal}]=checkedRefusals(report,digest);
    const {proof}=refusal.conflict;
    assert.equal(refusal.conflict.conditional,conditional);
    assert.deepEqual(proof.expected,["sat","sat","sat","sat","unsat","sat"]);
    const script=join(dir,proof.file);
    assert.equal(hash(readFileSync(script)),proof.digest);
    assert.deepEqual(execFileSync("z3",["-smt2",script],{encoding:"utf8"}).trim().split("\n"),proof.expected);
    const changed=structuredClone(report);
    changed.singleExits[0].refusal.conflict.conditional=!conditional;
    assert.deepEqual(checkedRefusals(changed,digest),[]);
  }
  return {row,conflict,dispatch};
}

test("a length cycle excludes the pair only when both sends run",async t=>{
  const p=await pair(t,'x == owner + "a"','owner == y + "🐢"',{conditional:true});
  p.conflict();
  assert.match(p.dispatch("B","Ba"),/right_ok/);
  assert.match(p.dispatch("B",""),/left_ok/);
  assert.deepEqual(p.dispatch("B","Ba",false),["Box.left"]);
});

test("shared lengths use UTF-16, nonnegative operands and the other guard's literals",async t=>{
  for (const [left,right,word] of [
    ['x == owner + "é"','y == owner + "🐢"',"Bé"],
    ['x == owner + "🐢"','y == "a"',"B🐢"],
    ['x == "a" + "b"','y == "c"',"ab"],
  ]) {
    const p=await pair(t,left,right,{reverse:true});
    p.conflict();
    assert.match(p.dispatch("B",word),/right_ok/);
  }
});

test("successful appends agree on the spelling of a shared argument",async t=>{
  for (const [left,right,owner,word] of [
    ['x == "a" + "b"','y == "cd"',"B","ab"],
    ['x == owner + "🐢"','y == owner + "🐣"',"B","B🐢"],
    ['x == "é" + owner','y == "e" + owner',"A","éA"],
    ['x == owner + owner','y == "xy"',"z","zz"],
    ['x == owner + "2"','y != owner + "2"',"z","z2"],
    ['x == "ab" + "c"','y != "a" + "bc"',"","abc"],
  ]) {
    const p=await pair(t,left,right,{reverse:true});
    p.conflict();
    assert.match(p.dispatch(owner,word),/right_ok/);
  }
});

test("reordered atoms, empty suffixes and unequal strings of equal length can pass together",async t=>{
  for (const [left,right,owner,word] of [
    ['x == owner + "🐢"','y == ("a" + "bc") + "🐢"',"abc","abc🐢"],
    ['x == owner + ""','owner == y + ""',"",""],
    ['x == owner + "a"','y != owner + "b"',"B","Ba"],
    ['x == "a" + "bc"','y == "ab" + "c"',"","abc"],
    ['x == owner + "a"','y == "a" + owner',"aa","aaa"],
    ['x == owner + owner','y == "🐢🐢"',"🐢","🐢🐢"],
    ['x == "z" || x == owner + "🐢"','y == "z"',"B","z"],
  ]) for (const reverse of [false,true]) {
    const p=await pair(t,left,right,{reverse});
    assert.equal(p.row.status,"open");
    assert.match(p.row.reason,/permits joint admission/);
    const names=["Box.left","Box.right"];
    assert.deepEqual(p.dispatch(owner,word),reverse?names.reverse():names);
  }
});

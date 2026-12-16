// Agreement means full terminal data even when both public displays match.
// Keep the service, scheduling and delivery assumptions outside the formula.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { agreement, checkEquation, question } from "../../compiler/bin/model/receipt-equation.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const app = resolve(import.meta.dirname,"../auto-holdout/supply/app.gamma");
const source = readFileSync(app,"utf8");
const q = { from:"Booking",direct:"Pool.move::Moved",loss:"Pool.move::TimedOut",
  checking:"Checking",recovered:"Pool.receipt::Found" };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-compare-receipts-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("one real pair opens a comparison over every successful receipt on that path",async t=>{
  const dir = scratch(t);
  const out = invoke(dir,bin,["review",app,"--out","proof"]);
  assert.equal(out.status,0,out.stderr);
  assert.match(out.stdout,/Proved from Booking.*Moved.*Found.*TimedOut.*Checking/);
  const e = JSON.parse(readFileSync(join(dir,"proof/report.json"))).evidence;
  const { program,samples,agreement:result } = e.receiptPaths;
  const [s] = samples;
  assert.deepEqual(question(s),q);
  assert.equal(s.sameTerminal,true);
  const [row] = result.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.proof.build,e.currentExecutions.program.digest);
  const script = join(dir,"proof","current",row.proof.file);
  assert.equal(hash(readFileSync(script)),row.proof.digest);
  assert.deepEqual(invoke(dir,"z3",[script]).stdout.trim().split(/\r?\n/),["sat","unsat"]);
  const p = await enforcedProgram(bin,app);
  const plan = inductionPlan(bin,app,program.digest);
  // A mismatched proof cannot erase either an observation or its control.
  for (const alternate of [
    { ...s,sameTerminal:false },{ ...s,difference:{ path:["views"] } },
    { ...s,control:{ ...s,sameTerminal:false } }
  ]) assert.equal(agreement(p,plan,[alternate]).rows[0].status,"disagreement");
  assert.throws(()=>checkEquation(p,{...plan,digest:"old"},q),/build/);
  assert.throws(()=>checkEquation(p,plan,{...q,loss:"Pool.move::Expired"}),/shared reply/);
  const target = plan.handlers.find(h=>h.event===q.recovered);
  delete target.routes.find(r=>r.to==="Done").updates["saved.move.stock_revision"];
  assert.throws(()=>checkEquation(p,plan,q),/fully represented|Incomplete/);
  const done = plan.states.find(s=>s.tag==="Done");
  delete done.shape["saved.move.stock_revision"];
  assert.throws(()=>checkEquation(p,plan,q),/fully represented/);
});

const marker = "on Pool.receipt::Found(proof) => {";
const replace = s=>source.replace(marker+"\n      if valid_receipt(move, proof)",marker+"\n      if "+s);

test("independent clocks and every saved field matter even when a sample could agree",async t=>{
  const file = join(scratch(t),"app.gamma");
  for (const [text,want] of [
    [source,"proved"],
    [replace('proof.reference != "" && proof.move == move'),"proved"],
    [replace('valid_receipt(move, proof) && proof.reference != "M-392"'),"open"],
    [replace('proof.move == move'),"open"],
    [source.replace("enter Checking(move)",'enter Checking(move with { space_revision: "other" })'),"open"]
  ]) {
    writeFileSync(file,text);
    const p = await enforcedProgram(bin,file), plan = inductionPlan(bin,file,p.info.digest);
    const result = checkEquation(p,plan,q);
    assert.equal(result.status,want,result.reason);
  }
});

const small = `module Book
version 1
external Index {
  send append(entry: Nat, timeout: Duration) -> Logged(Nat) | TimedOut | UncertainCrash
  send readonly check(entry: Nat, timeout: Duration) -> Present(Nat) | TimedOut
}
states v1 { Posting Looking terminal Done(Nat) terminal Missing }
machine Book() uses Index {
  init() => { send Index.append(9, timeout: 1s) enter Posting }
  state Posting {
    on Index.append::Logged(v) => enter Done(v)
    on Index.append::{TimedOut | UncertainCrash} => {
      send Index.check(9, timeout: 1s)
      enter Looking
    }
  }
  state Looking {
    on Index.check::Present(v) => enter Done(v + 1)
    on Index.check::TimedOut => enter Missing
  }
}
view v1 -> String { Posting | Looking => "busy" Done(n) => "ok" Missing => "lost" }`;

test("same tag and view can hide different data, and a fault can prevent any comparison",async t=>{
  const file = join(scratch(t),"app.gamma");
  for (const [body,want] of [
    ["enter Done(v + 1)","open"],["enter Done(v)","proved"],
    ["{ let bad = 1 / (v - v) enter Done(v) }","unreached"]
  ]) {
    writeFileSync(file,small.replace("enter Done(v + 1)",body));
    const p = await enforcedProgram(bin,file);
    const seeds = { groups:new Map([["check",[[{init:{},atMs:0}]]]]),gaps:new Set() };
    const r = await receiptPaths(bin,file,p.info.digest,seeds);
    if (want==="unreached") {
      assert.equal(r.status,want,r.error);
      assert.equal(r.agreement,undefined);
      continue;
    }
    assert.equal(r.status,"sampled",r.error);
    const [s] = r.samples;
    assert.equal(s.difference,undefined);
    assert.equal(s.sameTerminal,want==="proved");
    assert.equal(r.agreement.rows[0].status,want);
  }
});

test("a shared cutoff can separate equal written branches as clocks advance",async t=>{
  const file = join(scratch(t),"app.gamma");
  writeFileSync(file,small.replace("Book()","Book(limit: Instant)").replace("v + 1","v")
    .replaceAll("enter Done(v)","if now < limit { enter Done(v) } else { enter Missing }"));
  const p = await enforcedProgram(bin,file);
  for (const limit of [999,1000,1001]) {
    const groups = new Map([["check",[[{init:{limit},atMs:0}]]]]);
    const r = await receiptPaths(bin,file,p.info.digest,{groups,gaps:new Set()});
    assert.equal(r.status,"sampled",r.error);
    const [row] = r.agreement.rows, [s] = r.samples;
    assert.equal((row.initial ?? s).sameTerminal,limit>1000);
    assert.equal(row.status,"open");
    assert.equal(s.sameTerminal,false);
    if (limit>1000) {
      assert.equal(s.suggested.changedClock,true);
      assert.equal(s.direct.history.inputs[0].atMs < limit,true);
      const at = s.recovered.history.inputs.at(-1).atMs;
      assert.ok(at>=limit && at<2000);
    }
  }
});

test("only an actual owner change can support the crash equation",async t=>{
  const dir = scratch(t), file = join(dir,"app.gamma");
  const lookup = "send Index.check(9, timeout: 1s)";
  const source = small.replace("Posting Looking terminal","Posting Looking(Nat) terminal")
    .replace("on Index.append::{TimedOut | UncertainCrash} => {",
      "on Index.append::TimedOut => { "+lookup+" enter Looking(0) }\n    on Index.append::UncertainCrash => {")
    .replace("enter Looking\n","enter Looking(1)\n").replace("state Looking {","state Looking(delta) {")
    .replace("enter Done(v + 1)","enter Done(v + delta)")
    .replace('String { Posting | Looking => "busy" Done(n) => "ok" Missing => "lost" }', "Nat { Posting | Looking => 0 Done(n) => n Missing => 0 }");
  writeFileSync(file,source);
  const r = invoke(dir,bin,["review","app.gamma","--out","proof"]);
  const e = JSON.parse(readFileSync(join(dir,"proof/report.json"))).evidence;
  const a = e.receiptPaths, b = e.reopenedReceipts;
  assert.ok(a && b,r.stdout+r.stderr);
  assert.equal(a.status,"sampled",a.error);
  assert.equal(b.status,"sampled",b.error);
  const [direct] = a.samples, [other] = b.samples;
  assert.deepEqual(direct.recovered.history.reboots,[]);
  assert.equal(a.agreement.rows[0].status,"proved");
  assert.equal(b.agreement.rows[0].status,"open");
  assert.equal(b.agreement.rows[0].loss,"Index.append::UncertainCrash");
  assert.equal(other.difference.after,other.difference.before+1);
  assert.match(r.stdout,/Index.check::Present after reopening/);
  const { history:h } = other.recovered;
  assert.deepEqual(h.reboots,[{ attemptId:1,kind:"Index.append",atMs:0,boot:1 }]);
  assert.equal(h.read.boot,2);
  assert.equal(h.read.attemptId,2);
  assert.equal(h.inputs[0].event.kind,"Index.append::UncertainCrash");
  assert.deepEqual(h.inputs[0].event.payload,{attemptId:1});
  assert.deepEqual(h.inputs[1].event.payload,other.direct.history.inputs[0].event.payload);
  assert.deepEqual(h.records,other.direct.history.records);
  assert.equal(h.records.length,1);
  const safe = source.replace("Looking(1)","Looking(0)");
  writeFileSync(file,safe);
  const p = await enforcedProgram(bin,file);
  const seeds = {groups:new Map([["a",[[{init:{},atMs:0}]]]]),gaps:[]};
  const accepted = await receiptPaths(bin,file,p.info.digest,seeds,undefined,dir,"UncertainCrash");
  const [row] = accepted.agreement.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.proof.file,"receipt-reopened-0.smt2");
  assert.deepEqual(invoke(dir,"z3",[row.proof.file]).stdout.trim().split(/\r?\n/),["sat","unsat"]);
  // A lost reply need not lead to this lookup at all.
  writeFileSync(file,safe.replace(lookup+"\n      enter Looking(0)","enter Missing"));
  const changed = await enforcedProgram(bin,file);
  const missing = await receiptPaths(bin,file,changed.info.digest,seeds,undefined,undefined,"UncertainCrash");
  assert.equal(missing.status,"unreached",missing.error);
  assert.equal(missing.agreement,undefined);
});

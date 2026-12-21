import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { afterInput } from "../../compiler/bin/model/after-input.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { exchangeGroups } from "../../compiler/bin/model/exchange-proof.mjs";
import { withDecisionScopes } from "../../compiler/bin/model/exchange-scopes.mjs";
import { inductionPlan, checkedInductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { solve } from "../../compiler/bin/model/source-prefix.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const original = stripped("04-bench/exp2-payout/payout.gamma");
const pay = "Bank.bank_payout", fail = "Checks.run_budget::Fail";
const bounds = { bytes:8<<20, sites:384, handlers:192, groups:24, fields:24 };
function fixture(t,source = original) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-after-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"entry.gamma");
  writeFileSync(file,source);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  return { dir,file };
}

async function prepare(file,omit) {
  const p = await program(gamma,file);
  let plan;
  if (omit) {
    const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
    const init=raw.handlers[0].routes.find(r=>r.sends.length);
    assert.ok(Object.hasOwn(init.updates,omit));
    delete init.updates[omit];
    plan=checkedInductionPlan(raw,p.info.digest);
  } else plan=inductionPlan(gamma,file,p.info.digest);
  const groups = exchangeGroups(plan,p,bounds,new Set());
  return { machine:p.machine, plan, groups };
}

function run(machine,early) {
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"first", nowMs:() => 0 });
  try {
    const id = "id";
    db.createInstance(machine,id,{req:"abc",amount:100});
    const [budget,compliance] = db.claimPendingOutbox(id,0,machine.protocol.command);
    const send = (kind,payload,c) => db.dispatchEvent(machine,id,{kind,payload,...(c &&
      { attemptId:c.attemptId,claimGen:c.claimGen })});
    const approve = () => send("Approve",{who:"x",sig:"sig:abc:x",epoch:1});
    if (early) assert.ok(approve().deferred);
    assert.ok(send("Checks.run_compliance::Pass",undefined,compliance).accepted);
    const r = send(fail,"over",budget);
    assert.ok(r.accepted);
    if (!early && r.state.tag === "WaitingApproval") assert.ok(approve().accepted);
    return db.claimPendingOutbox(id,0,machine.protocol.command).map(c => c.kind);
  } finally { db.close(); }
}

test("a failed check excludes a new payment, even after FIFO replay",async t => {
  const {dir,file} = fixture(t);
  const r = await exchanges(gamma,file,undefined,dir);
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.afterInput.status,"proved",r.afterInput.error);
  assert.equal(r.afterInput.excluded.length,8);
  for (const kind of ["budget","compliance"]) {
    const event = "Checks.run_" + kind + "::Fail";
    const row = r.rows.find(x => x.event === event && x.operation === pay);
    assert.equal(row.reachability,"excluded");
    assert.deepEqual(row.fields,[]);
    assert.ok(r.rows.some(x => x.event === event && x.operation !== pay && x.example));
  }
  const script = readFileSync(join(dir,"after-input.smt2"),"utf8");
  assert.equal(hash(script),r.afterInput.proof.digest);
  assert.deepEqual(solve(script,bounds).split("\n"),r.afterInput.proof.expected);
  // Begin with an impossible history marker. The first initialization
  // must now violate the certificate even with the same source guards.
  assert.equal(solve(script.replace("(= marked 0)","(= marked 999)"),bounds).split("\n")[1],"sat");
  assert.match(exchangeMessages(r).join("\n"),/No new Bank\.bank_payout.*Checks\.run_budget::Fail/);
  const {machine} = await prepare(file);
  for (const early of [false,true]) assert.deepEqual(run(machine,early),[]);
});

test("skip rejection on just one route and the bank write really can happen",async t => {
  const {file} = fixture(t,original.replace("None => enter Rejected(why)","None => enter WaitingApproval { notes: None }"));
  const {machine,plan,groups} = await prepare(file);
  const {summary} = afterInput(plan,machine,groups,bounds);
  assert.equal(summary.status,"proved",summary.error);
  const blocked = e => summary.excluded.some(x => x.event === e && x.operation === pay);
  assert.equal(blocked(fail),false);
  assert.equal(blocked("Checks.run_compliance::Fail"),true);
  for (const early of [false,true]) assert.deepEqual(run(machine,early),[pay]);
});

test("counts matter, and an extra call or opaque assignment must weaken the result",async t => {
  const send="send Checks.run_budget(req, amount, timeout: 10s)";
  const extra=original.replace(send,send+"\n    "+send);
  assert.notEqual(original,extra);
  for (const change of ["extra","defer","unknown","conflict","limit"]) {
    const {file}=fixture(t,change==="extra"?extra:original);
    const {machine,plan,groups} = await prepare(file,change==="unknown"?"saved.budget.#isSome":undefined);
    if (change === "defer") machine.source.states.Checking.defer.push(fail);
    const row = groups.find(g => g.row.event === fail && g.row.operation === pay).row;
    if (change === "conflict") row.example = {};
    const {summary} = afterInput(plan,machine,groups,change === "limit" ? {...bounds,bytes:16} : bounds);
    if (change === "conflict") assert.equal(summary.status,"disagreement");
    else if (change === "limit") assert.equal(summary.status,"open");
    else assert.equal(summary.status,"proved",summary.error);
    assert.notEqual(row.reachability,"excluded",change);
  }
});

const captions = stripped("04-bench/auto-holdout/field/subtitle/app.gamma");
const reenter = captions.replace("stay Checking(w with { other: Some(en.at)", "enter Checking(w with { other: Some(en.at)");
const french = "Catalog.locate.french::Found";
const immediate = row => row.event === french && row.scope === "same-decision";

// Deliberately try the retired reply. The same two answers can queue
// work in the opposite order, or in either order with a stay.
function attach(machine,englishFirst) {
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"captions",nowMs:()=>0});
  try {
    const id = "upload", claim = () => db.claimPendingOutbox(id,0,machine.protocol.command);
    db.createInstance(machine,id,{cut:"final",english:"en",french:"fr"});
    const [en,fr] = claim();
    const answer = ({kind,attemptId,claimGen,payload}) => db.dispatchEvent(machine,id,{
      kind:kind+"::Found",attemptId,claimGen,payload:{...payload,at:payload.file === "en" ? 21 : 12}
    });
    assert.ok(answer(englishFirst ? en : fr).accepted);
    assert.deepEqual(claim(),[]);
    const second = answer(englishFirst ? fr : en);
    if (second.duplicate) {
      assert.equal(db.db.prepare("SELECT status FROM outbox WHERE attempt_id=?").get(fr.attemptId).status,"Cancelled");
      assert.deepEqual(claim(),[]);
      return false;
    }
    assert.ok(second.accepted);
    const [write] = claim();
    assert.equal(write.kind,"Feed.attach");
    assert.deepEqual(write.payload,{cut:"final",english:"en",french:"fr",shift:9});
    return true;
  } finally { db.close(); }
}

test("re-entry excludes one issuing decision but permits the same write later",async t => {
  const {dir,file} = fixture(t,reenter);
  const r = await exchanges(gamma,file,undefined,dir);
  assert.equal(r.status,"analyzed",r.error);
  const {proof,excluded,immediate:[q],operations} = r.afterInput;
  assert.deepEqual(excluded,[]);
  assert.equal(q.event,french);
  assert.equal(r.rows.find(immediate).reachability,"excluded");
  assert.ok(r.rows.find(x => x.event === french && x.later).pairs);
  const text = exchangeMessages(r).join("\n");
  assert.match(text,/french::Found in Checking cannot queue Feed.attach in that decision/);
  assert.doesNotMatch(text,/No new Feed.attach after Checking/);
  const script = readFileSync(join(dir,"after-input.smt2"),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(solve(script,bounds).split("\n"),proof.expected);
  const at = script.indexOf("; no Feed.attach during " + french);
  assert.ok(at > 0 && q.queries.length);
  const count = operations.indexOf("Catalog.locate.french");
  const weaker = script.slice(0,at)+script.slice(at).replace("(> pending"+count+" 0)","true");
  assert.equal(solve(weaker,bounds).split("\n")[q.queries[0]],"sat");
  const {machine} = await prepare(file);
  assert.equal(attach(machine,true),false);
  assert.equal(attach(machine,false),true);
  writeFileSync(file,captions);
  const restored = await exchanges(gamma,file);
  assert.ok(restored.rows.find(immediate).pairs);
  assert.equal(attach((await prepare(file)).machine,true),true);
});

test("deferred, unknown, duplicated or unproved requests cannot establish the narrow exclusion",async t => {
  const {file} = fixture(t,reenter);
  for (const edit of ["defer","unknown","duplicate","size","conflict"]) {
    const {plan,machine,groups} = await prepare(file);
    const all = withDecisionScopes(groups,bounds,new Set());
    const row = all.find(g => immediate(g.row)).row;
    const init = plan.handlers[0].routes.find(r => r.sends.length);
    if (edit === "defer") machine.source.states.Checking.defer.push(french);
    if (edit === "unknown") delete init.updates["saved.other.#isSome"];
    if (edit === "duplicate") init.sends.push(init.sends.find(s => s.operation === "Catalog.locate.french"));
    if (edit === "conflict") row.example = {};
    const {summary} = afterInput(plan,machine,all,edit === "size" ? {...bounds,bytes:16} : bounds);
    assert.notEqual(row.reachability,"excluded",edit);
    if (edit === "conflict") assert.equal(summary.status,"disagreement");
    else assert.equal(summary.status,"open",edit);
  }
});

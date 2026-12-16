import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { afterInput } from "../../compiler/bin/model/after-input.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { exchangeGroups } from "../../compiler/bin/model/exchange-proof.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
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

async function prepare(file) {
  const p = await program(gamma,file);
  const plan = inductionPlan(gamma,file,p.info.digest);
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
  const {file} = fixture(t);
  for (const change of ["extra","defer","unknown","conflict","limit"]) {
    const {machine,plan,groups} = await prepare(file);
    const init = plan.handlers[0].routes[0];
    if (change === "extra") init.sends.push(init.sends[0]);
    if (change === "defer") machine.source.states.Checking.defer.push(fail);
    if (change === "unknown") delete init.updates["saved.budget.#isSome"];
    const row = groups.find(g => g.row.event === fail && g.row.operation === pay).row;
    if (change === "conflict") row.example = {};
    const {summary} = afterInput(plan,machine,groups,change === "limit" ? {...bounds,bytes:16} : bounds);
    if (change === "conflict") assert.equal(summary.status,"disagreement");
    else if (change === "limit") assert.equal(summary.status,"open");
    else assert.equal(summary.status,"proved",summary.error);
    assert.notEqual(row.reachability,"excluded",change);
  }
});

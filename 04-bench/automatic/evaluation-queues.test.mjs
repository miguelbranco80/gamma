import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { queueRequirements } from "../../compiler/bin/model/evaluation-queues.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const meter = `module Meter
version 1
external Scale { send readonly read(timeout: Duration) -> Yes | TimedOut }
event { Next Finish }
states v1 { Reading(Nat) terminal Value(Int) }
machine Meter uses Scale {
  init() => { send Scale.read(timeout: 5s) enter Reading(0) }
  state Reading(n) {
    on Next => { send Scale.read(timeout: 5s) enter Reading(n + 1) }
    on Finish => if n == 3 { enter Value(9007199254740991 + 1) } else { enter Value(n) }
    on Scale.read::{Yes | TimedOut} => enter Value(0)
  }
}`;

function inspect(t, text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-queued-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,text);
  const proof = sourceFacts(gamma,file,dir);
  assert.equal(proof.status,"proved",proof.error);
  const e = proof.evaluation;
  assert.equal(e.status,"analyzed",e.error);
  const sites = e.sites.filter(s => s.status === "open");
  const cert = readFileSync(join(dir,e.proof.file),"utf8");
  assert.equal(hash(cert),e.proof.digest);
  assert.equal(e.proof.requires,proof.proof.digest);
  return {sites,cert,file,proof};
}

function solve(input) {
  const r = spawnSync("z3", ["-in","-smt2"], {input,encoding:"utf8"});
  assert.equal(r.status,0,r.stdout+r.stderr);
  return r.stdout.trim();
}

test("the scheduler has three open increments, none can overflow after any small number of retries", t => {
  const {sites,cert,proof} = inspect(t,stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  assert.equal(sites.length,3);
  const bound = String(BigInt(Number.MAX_SAFE_INTEGER) + 1n);
  for (const s of sites) {
    assert.equal(s.label,"Running.retries");
    assert.equal(s.outsideStore,"attempt-id");
    assert.deepEqual(s.requiresQueued,{ operation:"ChildRuntime.run_child",atLeast:bound });
  }
  assert.equal(solve(cert),"unsat");
  assert.equal(solve(cert.replace("(< n0 " + bound + ")", "(< n0 9007199254740993)")),"sat");
  const lines = [];
  printInduction(proof,x => lines.push(x));
  assert.match(lines.join("\n"),/3 unresolved/);
  assert.match(lines.join("\n"),/SQLite runs out of attempt IDs/);
  assert.match(lines.join("\n"),/at least 9,007,199,254,740,992 earlier ChildRuntime.run_child requests queued/);
});

test("an earlier request still counts when retired, even if the adapter never ran", async t => {
  const {sites,cert,file,proof} = inspect(t,meter);
  const site = sites.find(s => s.event === "Finish");
  assert.equal(site.outsideStore,undefined);
  assert.deepEqual(site.requiresQueued,{operation:"Scale.read",atLeast:"4"});
  assert.equal(solve(cert),"unsat");
  assert.equal(solve(cert.replace("(< n0 4)","(< n0 5)")),"sat");
  const replay = await expressionReplay(gamma,file,proof);
  assert.equal(replay.status,"failed",replay.error);
  assert.deepEqual(replay.firstFailure.trace.slice(1).map(s => s.event.kind),["Next","Next","Next","Finish"]);

  const {bindings:{meterMachine:m}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>0});
  try {
    for (let n = 0; n <= 5; n++) {
      const id = "run-" + n;
      store.createInstance(m,id,{});
      for (let j = 0; j < n; j++) store.dispatchEvent(m,id,{kind:"Next"});
      const rows = () => store.db.prepare("SELECT status FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id)
        .map(row => row.status);
      const before = rows();
      assert.deepEqual(before,[...Array(n).fill("Cancelled"),"Pending"]);
      const finish = () => store.dispatchEvent(m,id,{kind:"Finish"});
      if (n === 3) {
        assert.throws(finish,ArithmeticError);
        assert.deepEqual(store.getState(id).state,{tag:"Reading",value:3});
        assert.deepEqual(rows(),before);
      } else {
        finish();
        assert.deepEqual(store.getState(id).state,{tag:"Value",value:n});
      }
    }
  } finally { store.close(); }
});

test("a later overflow moves the requirement, a broken counter removes it", t => {
  const finish = text => inspect(t,text).sites.find(s => s.event === "Finish");
  assert.equal(finish(meter.replace("n == 3","n == 37")).requiresQueued.atLeast,"38");
  const changed = finish(meter.replace("n + 1","n + 3"));
  assert.equal(changed.status,"open");
  assert.equal(changed.requiresQueued,undefined);
  const early = finish(meter.replace("n == 3","n == 0"));
  assert.equal(early.status,"open");
  assert.equal(early.requiresQueued,undefined);
});

test("optimization cannot add an unchecked requirement", () => {
  const operation = "Bus.step", a = "queued(Bus.step)";
  const h = {from:"Ready"}, pre = new Map([[h,{[a]:"n0"}]]);
  const model = {header:"(declare-const n0 Int)\n",operations:[{operation}],
    states:new Map([["Ready",{facts:[{a,op:"=="}]}]])};
  for (const output of ["sat\n((n0 5))","sat\n((n0 4.5))","unknown","sat\n((n1 6))",null]) {
    const item = {h,row:{status:"open"},failure:"(= n0 4)"};
    queueRequirements([item],model,pre,script => {
      if (output === null) throw new Error("timeout");
      return script.includes("minimize") ? output : solve(script);
    });
    assert.deepEqual(item.row,{status:"open"});
    assert.equal(item.earlier,undefined);
  }
});

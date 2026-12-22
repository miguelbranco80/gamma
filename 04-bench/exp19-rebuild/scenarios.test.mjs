import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const here = import.meta.dirname;
const gamma = resolve(here,"../../compiler/bin/gamma");
const read = file => readFileSync(resolve(here,file),"utf8");

function run(file,code=0) {
  const p = spawnSync(gamma,["test",file,"--json"],{encoding:"utf8",timeout:15000});
  assert.equal(p.status,code,p.stdout+p.stderr);
  return JSON.parse(p.stdout);
}

function mutated(t,script,code,program) {
  const dir = mkdtempSync(join(tmpdir(),"scenarios-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"example.test.gamma");
  if (program) {
    writeFileSync(join(dir,"approval.gamma"),read("../exp2-payout/approval.gamma"));
    writeFileSync(join(dir,"changed.gamma"),program);
    script = script.replace("../exp2-payout/payout.gamma","./changed.gamma");
  }
  writeFileSync(file,script.replaceAll('use "../','use "'+resolve(here,"..")+'/'));
  return run(file,code);
}

test("real clocks, failed commands, FIFO replay, two callers and independent orders", () => {
  const p = run(join(here,"payout.test.gamma"));
  assert.deepEqual(p.tests.map(t=>t.orders),[6,1]);
  assert.equal(p.assertions,40);
  assert.equal(run(join(here,"writer.test.gamma")).assertions,12);
});

test("a clock drift is caught even when the transition is otherwise legal", t => {
  const bad = read("../exp2-payout/payout.gamma").replace("after 5s => RetryNow","after 4s => RetryNow");
  const r = mutated(t,read("payout.test.gamma"),1,bad);
  assert.match(r.example.error,/Expected 1 Bank.bank_payout requests, got 2/);
  assert.ok(r.example.order.length > 5);
});

test("the local evidence oracle must agree with the generated replies", t => {
  const r = mutated(t,read("writer.test.gamma").replace('entry:"e1"','entry:"elsewhere"'),1);
  assert.match(r.example.error,/evidence|verif|receipt/i);
});

test("a stale or fabricated handoff cannot be a passing example", t => {
  const script = read("payout.test.gamma");
  const r = mutated(t,script.replace("reply Bank.bank_lookup::NotFound","reply Bank.bank_payout::Paid(\"fake\")"),1);
  assert.match(r.example.error,/active handoff/);
  const crash = mutated(t,script.replace("bank_payout::TimedOut","bank_payout::UncertainCrash"),1);
  assert.match(crash.example.error,/restart/);
});

test("empty cases, malformed fields, excess orders and unsupported steps fail closed", t => {
  for (const body of ["start {}", "start {req:1,req:2}", "run external",
    "any_order {send A send B send C send D send E} any_order {send A send B} expect state Open"]) {
    const result = mutated(t,'use "../exp2-payout/payout.gamma"\ntest bad { '+body+" }",2);
    assert.equal(result.status,"invalid");
  }
});

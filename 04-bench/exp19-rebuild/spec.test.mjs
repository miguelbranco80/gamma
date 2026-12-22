import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = readFileSync(new URL("../exp18-prototype/independent/cistern.gamma",import.meta.url),"utf8");
const body = source.slice(0, source.indexOf("checks {"));
const rules = source.slice(body.length);
const claim = "contract { invariant awake: always (in Monitoring) }";
const external = `spec Cistern {\n${rules}${claim}\n}`;
const include = 'spec "level.spec.gamma"\n';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),"gamma-spec-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  function write(file, text) { writeFileSync(join(cwd,file),text); }
  function run(...args) {
    const r = spawnSync(gamma,args,{cwd,encoding:"utf8",timeout:30000,maxBuffer:16<<20});
    assert.ifError(r.error);
    return r;
  }
  write("level.gamma",body+include);
  write("level.spec.gamma",external);
  return {cwd,write,run};
}

test("owner and inline declarations prove the same rules, including an actual faulty edit",t=>{
  const {write,run}=fixture(t);
  const verdict = (...args)=>run("verify","level.gamma","--core","--require","Inv_awake","--json",...args);
  function rows(r) {
    const report = JSON.parse(r.stdout);
    assert.equal(r.status,0,report.error ?? JSON.stringify(report.failures));
    const q=report.subjects[0].questions.filter(q=>q.id.startsWith("check/") || q.label==="awake");
    assert.equal(q.length,5);
    assert.ok(q.every(row=>row.status==="proved"));
    return q;
  }
  const archive=verdict("--out","proof");
  const side=rows(archive);
  assert.ok(side.every(q=>q.spec));
  assert.equal(verdict("--recheck","proof").status,0);
  write("level.spec.gamma",external+"\n// revised owner file\n");
  assert.notEqual(verdict("--recheck","proof").status,0);
  write("level.gamma",source+claim);
  const inline=rows(verdict());
  const results=q=>q.map(({id,status,trigger})=>[id,status,trigger]);
  assert.deepEqual(results(side),results(inline));
  for (const code of [source+claim, body+include]) {
    write("level.gamma",code.replace("percent >= 80","percent > 80"));
    const r=verdict();
    assert.equal(r.status,1,r.stderr);
    assert.ok(JSON.parse(r.stdout).failures.some(f=>f.id==="check/stop"));
  }
});

test("missing, mismatched, empty, code-bearing, duplicate or malformed companions fail closed",t=>{
  const {write,run}=fixture(t);
  const check=()=>run("check","level.gamma");
  for(const bad of [external.replace("Cistern","Elsewhere"),"spec Cistern {}",
    "spec Cistern { fn bad() -> Nat { 0 } }",external+" module Extra",external.replace("after.pumping","after.absent")]){
    write("level.spec.gamma",bad);
    const r=check();
    assert.notEqual(r.status,0,bad);
    assert.match(r.stderr,/level\.spec\.gamma/);
  }
  write("level.spec.gamma",external);
  for(const code of [source+include,body+include+include,body+include.replace("level","absent")]){
    write("level.gamma",code);
    assert.notEqual(check().status,0,code);
  }
});

test("companion, embedded contract and independent public policy have distinct origins",t=>{
  const {write,run}=fixture(t);
  write("level.gamma",body+include+'contract { assumes sensor: "One sample at a time" }');
  write("owner.policy","contract { invariant open: always (!is_terminal) }");
  const r=run("verify","level.gamma","--core","--policy","owner.policy","--require","Inv_open","--json");
  const report=JSON.parse(r.stdout);
  assert.equal(r.status,0,report.error ?? JSON.stringify(report.failures));
  const ds=report.subjects[0].declarations;
  assert.equal(ds.find(d=>d.name==="open").origin,"policy");
  assert.equal(ds.find(d=>d.name==="awake").spec,true);
  assert.equal(ds.find(d=>d.name==="sensor").spec,undefined);
});

const scenario = 'use "level.gamma"\ntest low { start {} send Sample {percent:10} expect view v1 == true }\n';

test("CI requires all owner claims and ties the archive to tests and sources",t=>{
  const {write,run}=fixture(t);
  const ci=(...a)=>run("ci","level.gamma","--json",...a);
  write("level.test.gamma",scenario);
  const first=ci("--out","proof");
  const r=JSON.parse(first.stdout);
  assert.equal(first.status,0,JSON.stringify(r.failures));
  assert.equal(r.tests.orders,1);
  assert.deepEqual(r.verification.required.sort(),["Inv_awake","check/hold","check/refill","check/starts_off","check/stop"]);
  assert.equal(ci("--recheck","proof").status,0);
  write("level.test.gamma",scenario.replace("10","11"));
  const changed=ci("--recheck","proof");
  assert.notEqual(changed.status,0);
  assert.match(changed.stdout,/manifest differs/);
  write("level.test.gamma",scenario);
  write("level.spec.gamma",external.replace("always (in Monitoring)","always (!in Monitoring)"));
  const bad=ci();
  assert.notEqual(bad.status,0);
  const result=JSON.parse(bad.stdout);
  assert.equal(result.tests.status,"passed");
  assert.ok(result.failures.some(f=>f.id==="Inv_awake"));
});

test("CI refuses an unclaimed program, absent proof, missing or mismatched tests, and stale results",t=>{
  const {write,run}=fixture(t);
  function reject(...a) {
    const runCI=run("ci","level.gamma","--json",...a);
    assert.notEqual(runCI.status,0);
    const r=JSON.parse(runCI.stdout);
    assert.equal(r.status,"unverified");
    return r.failures;
  }
  assert.match(reject()[0].reason,/level.test.gamma/);
  write("other.gamma",body+include);
  write("level.test.gamma",scenario.replace("level.gamma","other.gamma"));
  assert.match(reject()[0].reason,/exactly the selected/);
  write("level.test.gamma",scenario.replace("== true","== false"));
  assert.equal(reject()[0].id,"test/low");
  write("level.test.gamma",scenario);
  assert.equal(reject("--require","Inv_vanished")[0].id,"Inv_vanished");
  write("level.gamma",body);
  assert.match(reject()[0].reason,/No required/);
});

test("moving an owner contract preserves TLA+ bytes and the runtime veto on a wrong order",t=>{
  const {cwd,write,run}=fixture(t);
  const good=readFileSync(new URL("../exp2-payout/intro/payout.gamma",import.meta.url),"utf8");
  const wrong=good.replace("send Bank.pay(id,",'send Bank.pay("other",');
  assert.notEqual(wrong,good);
  const contract=`contract {
  enforce order on Bank.pay(order_id, value) => order_id == id && value == cents
  invariant no_blind_retry: always (sent(Bank.pay) <= 1)
}`;
  write("app.spec.gamma","spec Payout {\n"+contract+"\n}");
  // This test inspects only the state. A rejected start must come from
  // the runtime guard, independent of a test assertion about Bank.pay.
  write("app.test.gamma",'use "app.gamma"\ntest first { start {id:"A", cents:42} expect state Paying }');
  const scenario=()=>run("test","app.test.gamma","--json");
  write("app.gamma",wrong);
  assert.equal(scenario().status,0,"An unattached proposal must have no effect");
  for (const [folder,declarations] of [["inline",contract],["external",'spec "app.spec.gamma"']]) {
    write("app.gamma",good+"\n"+declarations);
    const model=run("tla","app.gamma",folder);
    assert.equal(model.status,0,model.stderr);
    assert.equal(scenario().status,0);
    write("app.gamma",wrong+"\n"+declarations);
    assert.equal(run("check","app.gamma").status,0);
    const denied=scenario();
    assert.equal(denied.status,1,denied.stderr);
    assert.match(JSON.parse(denied.stdout).example.error,/Contract order failed on Bank\.pay/);
  }
  for (const file of ["Payout.cfg","Payout.tla"]) {
    const text=readFileSync(join(cwd,"inline",file),"utf8");
    assert.match(text,/\bInv_no_blind_retry\b/);
    assert.equal(readFileSync(join(cwd,"external",file),"utf8"),text);
  }
});

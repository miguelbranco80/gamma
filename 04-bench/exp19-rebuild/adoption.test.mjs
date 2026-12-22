// Fixed owner choices after reading the prompt. This gate never invokes a
// model, imports the Advisor or executes a supplied suggestion.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");

function trial(t,folder,files) {
  const cwd=mkdtempSync(join(tmpdir(),"gamma-adoption-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  for (const file of files) copyFileSync(resolve(import.meta.dirname,"..",folder,file),join(cwd,file));
  const subject=files[0], name=subject.slice(0,-6);
  const original=readFileSync(join(cwd,subject),"utf8");
  function write(suffix,text) { writeFileSync(join(cwd,name+suffix),text+"\n"); }
  function run(...args) {
    const p=spawnSync(gamma,[...args,"--json"],{cwd,encoding:"utf8",timeout:120000,maxBuffer:48<<20});
    assert.ifError(p.error);
    assert.ok([0,1,2].includes(p.status),p.stderr);
    return {exit:p.status,...JSON.parse(p.stdout)};
  }
  return function check({module,claim,expect,example,from,to,peer}) {
    const label=claim.split(":",1)[0].split(" ")[1];
    const id="Inv_"+label;
    write(".test.gamma",example);
    write(".spec.gamma",`spec ${module} { contract { ${claim} } }`);
    const verify=()=>run("verify",subject,"--core","--require",id,...peer?["--peer",peer]:[]);
    const scenario=()=>run("test",name+".test.gamma");
    // An unreferenced proposal cannot silently enlarge the owner's contract.
    const absent=verify();
    assert.notEqual(absent.exit,0);
    assert.ok(absent.failures.some(f=>f.id===id),JSON.stringify(absent.failures));
    const approved=original+'\nspec "'+name+'.spec.gamma"';
    write(".gamma",approved);
    const ok=verify();
    assert.equal(ok.exit,0,JSON.stringify(ok.failures));
    assert.equal(ok.status,"met");
    assert.equal(scenario().status,"passed");
    assert.equal(approved.split(from).length,2,"Mutation must change exactly one site");
    write(".gamma",approved.replace(from,to));
    const broken=verify();
    assert.notEqual(broken.exit,0);
    assert.ok(broken.failures.some(f=>f.id===id && f.reason===expect),JSON.stringify(broken.failures));
    const exampleRun=scenario();
    assert.equal(exampleRun.status,"failed");
    assert.match(exampleRun.example.error,/Expected/);
  };
}

test("an initial definitive refusal must close the order as rejected",t=>{
  trial(t,"exp2-payout",["payout.gamma","approval.gamma"])({
    module:"PayoutFlow",
    claim:'invariant decisive_refusal: always ((seen(Bank.bank_payout::Fatal) && sent(Bank.bank_payout) == 1) ==> view(v1) == "Rejected")',
    from:"if p.attempts >= 2 {",to:"if p.attempts >= 1 {",expect:"refuted",
    example:`use "./payout.gamma"
test first_refusal {
  start {req:"P",amount:120}
  reply Checks.run_budget::Pass
  reply Checks.run_compliance::Pass
  send Approve {who:"M",sig:"sig:P:M",epoch:1}
  reply Bank.bank_payout::Fatal("refused")
  expect view v1 == "Rejected"
  expect no_pending
}`
  });
});

test("a lost watch answer must not submit the batch again",t=>{
  trial(t,"exp4-payments",["writer.gamma","payout-v2.gamma","protocol.gamma"])({
    module:"Writer",peer:"payout-v2.gamma",
    claim:"invariant single_submission: always (sent(Storage.write) <= 1)",
    from:`on Storage.watch::TimedOut => {
      send Storage.watch(batch, s.head, timeout: 5s)
      enter Watching(s)`,
    to:`on Storage.watch::TimedOut => {
      send Storage.write(batch, s.head, s.tail, timeout: 5s)
      enter Writing(s)`,expect:"possible",
    example:`use "./payout-v2.gamma"
use "./writer.gamma"
test read_again {
  start a {operation:"A",payee:"Ann",currency:"CHF",gross:10001}
  reply Approvals.check::Granted("ticket")
  reply Bank.post::Posted("p1")
  flush batch
  reply Storage.write::Submitted
  reply Storage.watch::TimedOut
  expect count Storage.write == 1
  expect count Storage.watch == 2
}`
  });
});

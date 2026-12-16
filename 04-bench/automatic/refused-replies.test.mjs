import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { ContractError,createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { guardsAtSource } from "../../compiler/bin/model/guard-at-source.mjs";
import { guardLines } from "../../compiler/bin/model/guard-at-source-text.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const locker=`module Locker
version 1
type Code = Int where self >= 1 && self <= 4
event { Again }
external Depot {
  send readonly find(bin: Code, timeout: Duration) -> Held(Code) | Missing | TimedOut
}
states v1 { Waiting terminal Found(Code) terminal Empty terminal Later }
machine Locker(requested: Code) uses Depot {
  init() => { send Depot.find(requested, timeout: 1s) enter Waiting }
  state Waiting {
    ignore Again
    on Depot.find::Held(n) => enter Found(n)
    on Depot.find::Missing => enter Empty
    on Depot.find::TimedOut => enter Later
  }
}
contract {
  enforce within on Depot.find::Held(bin,n) => n < bin
  enforce vacant on Depot.find::Missing(bin) => bin > 1
}`;
function setup(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-rejected-")),file=join(dir,"app.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,source);
  return {dir,file};
}
async function inspect(t,source) {
  const {dir,file}=setup(t,source),p=await enforcedProgram(bin,file);
  const result=await guardsAtSource(bin,file,{digest:p.info.digest,ignoredEnforcements:p.layout.rules.length},dir);
  assert.equal(result.status,"analyzed",result.error);
  const [row]=result.refusedReplies?.examples??[];
  return {row,result,fresh:()=>enforcedProgram(bin,file,p)};
}

test("two open guard checks jointly exclude every ordinary reply to one actual call",t=>{
  const {dir}=setup(t,locker);
  const cli=invoke(dir,bin,["review","app.gamma","--out","review","--brief"]);
  assert.equal(cli.status,0,cli.stdout);
  const {evidence:{guardDomain:g}}=JSON.parse(readFileSync(join(dir,"review/report.json")));
  assert.deepEqual(g.checks.map(c=>[c.reply,c.status]),[["Held","open"],["Missing","open"]]);
  const [row]=g.refusedReplies.examples;
  assert.deepEqual(row.call.payload,{bin:1});
  assert.equal(row.state,"Waiting");
  assert.equal(row.call.claimGen,1);
  assert.deepEqual(row.context,{requested:1});
  assert.deepEqual(row.replies.map(r=>r.answer),[{tag:"Held",value:1},{tag:"Missing"}]);
  assert.deepEqual(row.timeout,{state:"Later",atMs:1000});
  for (const {proof} of row.replies) {
    const file=join(dir,"review","current",proof.file);
    assert.equal(hash(readFileSync(file)),proof.digest);
    assert.deepEqual(proof.expected,["sat","unsat"]);
    assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  }
  for (const text of [cli.stdout,guardLines(g).join("\n")]) {
    assert.match(text,/No ordinary reply can pass.*Depot.find.*"bin":1/);
    assert.match(text,/separate run.*TimedOut.*Later/);
    assert.doesNotMatch(text,/Cannot start|deadlock|cannot finish/i);
  }
});

test("a second send site after timeout can be blocked while the first admits both variants",async t=>{
  const retry=locker.replace("states v1 { Waiting","states v1 { Initial Waiting")
    .replace("machine Locker(requested: Code)","machine Locker")
    .replace("  init() => { send Depot.find(requested, timeout: 1s) enter Waiting }",`  init() => { send Depot.find(2, timeout: 1s) enter Initial }
  state Initial {
    ignore Again
    on Depot.find::Held(n) => enter Found(n)
    on Depot.find::Missing => enter Empty
    on Depot.find::TimedOut => { send Depot.find(1, timeout: 1s) enter Waiting }
  }`);
  const {row,result}=await inspect(t,retry);
  assert.equal(result.refusedReplies.commands,2);
  assert.equal(row.call.attemptId,2);
  assert.deepEqual(row.call.payload,{bin:1});
  assert.equal(row.call.atMs,1000);
  assert.deepEqual(row.trace.map(r=>r.event),["init","Depot.find::TimedOut"]);
  assert.equal(row.timeout.atMs,2000);
});

test("one rejected claim can share a pump with a claim that finishes the instance",async t=>{
  const twins=locker.replace("machine Locker(requested: Code)","machine Locker")
    .replace("send Depot.find(requested, timeout: 1s)","send Depot.find(2, timeout: 1s)\n              send Depot.find(1, timeout: 1s)");
  const {row,fresh}=await inspect(t,twins);
  assert.equal(row.call.attemptId,2);
  const {machine}=await fresh();
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"twins",nowMs:()=>0});
  t.after(()=>db.close());
  const first=Promise.withResolvers();
  const runner=createRunner(machine,db,{execEmit(){},async execSend(call){
    return call.attemptId===1?first.promise:{tag:"Missing"};
  }});
  runner.create("job",{});
  const pump=runner.pump("job");
  await setImmediate();
  assert.equal(db.getState("job").state.tag,"Waiting");
  first.resolve({tag:"Held",value:1});
  await assert.rejects(pump,ContractError);
  assert.deepEqual(db.getState("job").state,{tag:"Found",value:1});
});

test("a rare accepted payload rules out a finding even if ordinary samples are refused",async t=>{
  const rare=locker.replace("Held(Code)","Held(Int)").replace("Found(Code)","Found(Int)")
    .replace("n < bin","n == 73211");
  const {row,fresh}=await inspect(t,rare);
  assert.equal(row,undefined);
  const {machine}=await fresh();
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"rare",nowMs:()=>0});
  t.after(()=>db.close());
  const runner=createRunner(machine,db,{execEmit(){},async execSend(){return {tag:"Held",value:73211};}});
  runner.create("job",{requested:1});
  await runner.pump("job");
  assert.deepEqual(runner.getState("job").state,{tag:"Found",value:73211});
});

test("an unguarded or admitted variant, blocked send, or empty response type gives no finding",async t=>{
  for (const src of [
    locker.replace(/^  enforce vacant.*$/m,""),
    locker.replace("bin > 1","bin == 1"),
    locker.replace("contract {","contract { enforce start on Depot.find(bin) => bin > 1"),
    locker.replace("type Code =", "type Void = Int where self > 0 && self < 0\ntype Code =")
      .replace("Held(Code)","Held(Void)").replace("Found(Code)","Found(Void)"),
  ]) assert.equal((await inspect(t,src)).row,undefined);
});

test("a failed payment confirmation leaves a lookup available on a separate timeout history",async t=>{
  const payout=stripped("04-bench/exp2-payout/intro/review.gamma")+
    "\ncontract { enforce amount on Bank.pay::Posted(dest,n,receipt) => n > 1 }";
  const {row}=await inspect(t,payout);
  assert.equal(row.call.readonly,false);
  assert.equal(row.call.payload.cents,1);
  assert.deepEqual(row.replies.map(r=>r.answer.tag),["Posted"]);
  assert.deepEqual(row.timeout,{atMs:5000,state:"Checking"});
  const expired=payout.replace("timeout: Duration)","timeout: Duration, safe_until: Instant)")
    .replace("TimedOut | UncertainCrash","TimedOut | UncertainCrash | Expired")
    .replace("{TimedOut | UncertainCrash}","{TimedOut | UncertainCrash | Expired}")
    .replace("cents, timeout: 5s)","cents, timeout: 5s, safe_until: now)");
  assert.equal((await inspect(t,expired)).row,undefined);
});

test("one blocked amount can be absent from both the ordinary samples and the source literals",async t=>{
  const source=stripped("04-bench/exp2-payout/intro/review.gamma")+
    "\ncontract { enforce eligible on Bank.pay::Posted(dest,n,r) => n + n != 146250 }";
  const {row,result}=await inspect(t,source);
  assert.equal(result.checks[0].status,"open");
  assert.equal(row.context.cents,73125);
  assert.equal(row.call.payload.cents,73125);
  assert.equal(row.trace[0].input.init.cents,73125);
  assert.equal(row.timeout.state,"Checking");
});

test("an actual string distinct from every literal remains distinct in the certificate",async t=>{
  const source=stripped("04-bench/exp2-payout/intro/review.gamma")+
    '\ncontract { enforce reference on Bank.pay::Posted(sent,n,r) => sent == "house" || sent != id }';
  const {row}=await inspect(t,source);
  assert.equal(row.context.id,row.call.payload.id);
  assert.notEqual(row.context.id,"house");
  const okay=source.replace('sent == "house" || sent != id','sent == "house" || r == sent');
  assert.equal((await inspect(t,okay)).row,undefined);
});

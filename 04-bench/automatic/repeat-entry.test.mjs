import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { decision } from "../../compiler/bin/model/guided-replay.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { repeatEntry,repeatLines,replayVisits } from "../../compiler/bin/model/repeat-entry.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const grain=readFileSync(resolve(import.meta.dirname,"../grain/main.gamma"),"utf8");
const missing="    on Lab.test::Missing => { enter Hold }\n";
const withdraw="on Withdraw => { enter Withdrawn }";
const bool=grain.replace("type Attempt = First | Last\n","").replace("Sampling(Attempt)","Sampling(Bool)")
  .replace("Sampling(First)","Sampling(false)").replace("Sampling(attempt)","Sampling(repeated)")
  .replace(/match attempt \{[^]*?Last => \{ enter Hold \}\n      \}/,`if repeated {
        enter Hold
      } else {
        send Lab.test(lot, timeout: 3s)
        enter Sampling(true)
      }`);
const camera=`module Focus
version 1
event { Abort }
external Lens { send readonly scan(id: String, timeout: Duration) -> Blurred | Clear | TimedOut }
states v1 { Checking(Nat) terminal Lost terminal Sharp terminal Stopped }
machine Focus(id: String, quiet: Bool) uses Lens {
  init() => { send Lens.scan(id, timeout: 400ms) enter Checking(1) }
  state Checking(n) {
    on Abort => enter Stopped
    on Lens.scan::Blurred => if n == 1 {
      send Lens.scan(id, timeout: 700ms)
      enter Checking(n+1)
    } else { enter Lost }
    on Lens.scan::Clear => enter Sharp
    on Lens.scan::TimedOut => enter Lost
  }
}`;

async function run(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-visit-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  writeFileSync(file,source);
  const result=await repeatEntry(bin,file,undefined,dir);
  if (result) assert.ok(["open","proved"].includes(result.status),result.error);
  if (result?.proof) {
    const saved=join(dir,result.proof.file);
    assert.equal(hash(readFileSync(saved)),result.proof.digest);
    assert.deepEqual(execFileSync("z3",[saved],{encoding:"utf8"}).trim().split(/\s+/),result.proof.expected);
  }
  return {result,file,lines:repeatLines(result)};
}
const get=(r,event)=>r.rows.find(row=>row.event===event);
const attempts=s=>s.trace.at(-1).attempts.map(r=>[r.attemptId,r.status]);

test("ordinary and Boolean visits agree. A timeout settles its own claim before another request queues",async t=>{
  const {result:r,lines}=await run(t,grain);
  assert.equal(r.status,"proved");
  assert.equal(r.explored.stores,8);
  assert.equal(lines.length,1);
  assert.match(lines[0],/TimedOut → requeue \/ Hold.*Missing → Hold.*Withdraw → Withdrawn/);
  const [first,again]=get(r,"Lab.test::TimedOut").samples;
  assert.deepEqual(attempts(first),[[1,"Settled"],[2,"Pending"]]);
  assert.deepEqual(first.calls.map(c=>c.attemptId),[1]);
  assert.deepEqual(again.calls.map(c=>c.attemptId),[1,2]);
  assert.deepEqual(again.trace.map(t=>t.input.atMs),[0,3000,6000]);
  assert.deepEqual(attempts(again),[[1,"Settled"],[2,"Settled"]]);
  for (const {trace} of get(r,"Lab.test::Missing").samples) assert.equal(trace.at(-1).state.tag,"Hold");
  const [one,two]=get(r,"Withdraw").samples;
  assert.deepEqual(attempts(one),[[1,"Cancelled"]]);
  assert.deepEqual(attempts(two),[[1,"Settled"],[2,"Cancelled"]]);
  assert.deepEqual(attempts(two.beforeHandoff),attempts(two));
  assert.deepEqual(two.beforeHandoff.calls.map(c=>c.attemptId),[1]);
  assert.deepEqual(two.calls.map(c=>c.attemptId),[1,2]);
  assert.equal(r.maxQueued,2);
  assert.deepEqual(r.retryOn,["Lab.test::TimedOut"]);
  assert.deepEqual((await run(t,bool)).lines,lines);
  const changed=grain.replace("          send Lab.test(lot,","          send Lab.test(bin,");
  const other=await run(t,changed);
  assert.deepEqual(other.lines,lines);
  const [a,b]=get(other.result,"Withdraw").samples[1].calls;
  assert.notDeepEqual(a.payload,b.payload);
});

test("the additional retry trigger exercises both orders and both repeated replies",async t=>{
  const {result:r,lines}=await run(t,grain.replace("on Lab.test::TimedOut","on Lab.test::{Missing | TimedOut}").replace(missing,""));
  assert.equal(r.explored.stores,12);
  assert.match(lines[0],/Missing or TimedOut → requeue \/ Hold/);
  for (const event of ["Lab.test::Missing","Lab.test::TimedOut","Withdraw"]) {
    const [one,afterMissing,afterTimeout]=get(r,event).samples;
    assert.deepEqual(one.trace[0].input,afterTimeout.trace[0].input);
    assert.deepEqual(one.trace[0].input,afterMissing.trace[0].input);
    assert.deepEqual(afterMissing.trace.slice(1).map(t=>t.input.event.kind),["Lab.test::Missing",event]);
    assert.deepEqual(afterTimeout.trace.slice(1).map(t=>t.input.event.kind),["Lab.test::TimedOut",event]);
    assert.equal(afterMissing.trace.at(-1).state.tag,event==="Withdraw" ? "Withdrawn" : "Hold");
  }
});

test("the second caller is handled but preserves the dispatched request. An ignored caller is different",async t=>{
  const {result:r,lines}=await run(t,grain.replace(withdraw,
    "on Withdraw => match attempt { First => { enter Withdrawn } Last => { stay Sampling(Last) } }"));
  assert.match(lines[0],/Withdraw → Withdrawn\s*\/\s*handled, waits/);
  assert.ok(lines.every(s=>s.length<=126));
  const [one,two]=get(r,"Withdraw").samples;
  assert.deepEqual(attempts(one),[[1,"Cancelled"]]);
  assert.deepEqual(attempts(two),[[1,"Settled"],[2,"Dispatched"]]);
  assert.deepEqual(attempts(two.beforeHandoff),[[1,"Settled"],[2,"Pending"]]);
  assert.equal(two.trace.at(-1).ignored,false);
  assert.equal(two.trace.at(-1).state.tag,"Sampling");
  const ignored=await run(t,grain.replace(withdraw,"ignore Withdraw"));
  assert.match(ignored.lines.join(" "),/Withdraw → ignored/);
  for (const sample of get(ignored.result,"Withdraw").samples) {
    assert.equal(sample.trace.at(-1).ignored,true);
    assert.equal(attempts(sample).at(-1)[1],"Dispatched");
  }
});

test("an ordinary answer in another program requeues while a timeout never does",async t=>{
  const {result:r,lines}=await run(t,camera);
  assert.equal(r.status,"proved");
  assert.match(lines.join(" "),/Blurred → requeue \/ Lost/);
  assert.match(lines.join(" "),/TimedOut → Lost/);
  assert.deepEqual((await run(t,camera.replace("enter Checking(n+1)","stay Checking(n+1)"))).lines,lines);
  const [one,two]=get(r,"Lens.scan::TimedOut").samples;
  assert.deepEqual(one.trace.map(x=>x.input.atMs),[0,400]);
  assert.deepEqual(two.trace.map(x=>x.input.atMs),[0,0,700]);
  assert.deepEqual(get(r,"Abort").samples.map(s=>s.trace.at(-1).state.tag),["Stopped","Stopped"]);
});

test("one easy sample cannot settle a branch, a caller reset or a third retry",async t=>{
  const conditional=camera.replace("enter Stopped","if quiet { enter Stopped } else { enter Lost }");
  const {result:r,lines}=await run(t,conditional);
  assert.equal(r.status,"proved");
  assert.equal(get(r,"Abort"),undefined);
  assert.doesNotMatch(lines.join(" "),/Abort/);
  for (const edit of [
    camera.replace("if n == 1","if n == 1 && quiet"),
    camera.replace("if n == 1","if n == 1 || quiet"),
    camera.replace("enter Stopped","stay Checking(1)"),
    camera.replace("Checking(n+1)","Checking(n)"),
    grain.replace("enter Sampling(Last)","enter Sampling(First)"),
  ]) assert.deepEqual((await run(t,edit)).lines,[]);
});

test("guarded refusals cannot be presented as committed outcomes",async t=>{
  const guarded=camera+'\ncontract { enforce never on Lens.scan::Clear(item) => item != item }';
  const {result:r,lines}=await run(t,guarded);
  assert.ok(r.gaps.includes("ContractError"));
  assert.equal(get(r,"Lens.scan::Clear").samples,undefined);
  assert.doesNotMatch(lines.join(" "),/Clear/);
  const blocked=await run(t,guarded.replace("::Clear(item)","::Blurred(item)"));
  assert.equal(blocked.result.status,"open");
  assert.deepEqual(blocked.lines,[]);
});

test("a stale source or changed SQLite request cannot support a visit",async t=>{
  const {result:r,file}=await run(t,camera);
  assert.equal((await repeatEntry(bin,file,r.digest+"x")).status,"unverified");
  const p=await enforcedProgram(bin,file),fresh=await enforcedProgram(bin,file,p);
  const m=fresh.machine;
  fresh.machine={...m,step(...args){
    const next=m.step(...args);
    return {...next,outboxCmds:next.outboxCmds.map(c=>({...c,payload:{id:"other"}}))};
  }};
  let frame;
  const script=get(r,"Lens.scan::Blurred").samples[0].trace.map(({input})=>{
    const step=decision(p,frame,input);
    frame=step.frame;
    return {input,...step};
  });
  await assert.rejects(replayVisits(fresh,script),RequestMismatch);
});

test("a service result and a caller input can have the same short name",async t=>{
  const source=camera.replaceAll("Abort","Blurred");
  const {result,lines}=await run(t,source);
  assert.equal(result.status,"proved");
  assert(lines.join(" ").includes("Lens.scan::Blurred → requeue / Lost"),lines);
  assert(lines.join(" ").includes("Blurred → Stopped both"),lines);
});

test("public review shows both visits and saves their proof",t=>{
  for (const [source,expected,stores] of [
    [grain,/TimedOut → requeue \/ Hold.*Missing → Hold both.*Withdraw → Withdrawn both/,8],
    [grain.replace("on Lab.test::TimedOut","on Lab.test::{Missing | TimedOut}").replace(missing,""),
      /Missing or TimedOut → requeue \/ Hold/,12],
    [grain.replace(withdraw,"on Withdraw => match attempt { First => { enter Withdrawn } Last => { stay Sampling(Last) } }"),
      /Withdraw → Withdrawn\s*\/\s*handled, waits/,8],
  ]) {
    const dir=mkdtempSync(join(tmpdir(),"gamma-review-wait-"));
    t.after(()=>rmSync(dir,{force:true,recursive:true}));
    writeFileSync(join(dir,"main.gamma"),source);
    const text=execFileSync(bin,["review","main.gamma","--brief","--out","audit"],{
      cwd:dir,encoding:"utf8",timeout:95000
    });
    const {evidence}=JSON.parse(readFileSync(join(dir,"audit/report.json")));
    const result=evidence.repeatEntry;
    assert.equal(result.status,"proved");
    assert.equal(result.maxQueued,2);
    assert.equal(result.explored.stores,stores);
    assert.match(text,expected);
    assert.match(text,/If Lab.test::Measured commits/);
    assert.equal(result.proof.file,"repeat-entry.smt2");
    const script=join(dir,"audit/current",result.proof.file);
    assert.equal(hash(readFileSync(script)),result.proof.digest);
    assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/),result.proof.expected);
  }
});

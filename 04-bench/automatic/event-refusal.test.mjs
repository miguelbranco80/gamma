import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {ContractError,SqliteGammaStore} from "@gamma/runtime";
import {branchConflict} from "../../compiler/bin/model/event-admission.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventJobs,eventRule} from "../../compiler/bin/model/event-rules.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedRefusals} from "../../compiler/bin/model/event-refusal.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const rail=`module Rail
version 1
event { Route(Int) }
external Sign {
  send turn(lane: Int, timeout: Duration) -> Set | TimedOut | UncertainCrash
}
states v1 { Choosing Turning terminal Off }
machine Rail uses Sign {
  init() => enter Choosing
  state Choosing after 2s => Stop {
    on Stop => enter Off
    on Route(n) => if n > 0 {
      send Sign.turn(n, timeout: 1s)
      enter Turning
    } else { stay Choosing }
  }
  state Turning {
    ignore Route
    on Sign.turn::{Set | TimedOut | UncertainCrash} => enter Off
  }
}
contract {
  enforce direction on Sign.turn(n) => n < 0
}`;

async function trial(t,source=rail) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-refused-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"rail.gamma");
  writeFileSync(file,source);
  const {digest}=inductionPlan(bin,file);
  const run=await eventRules(bin,file,digest,dir),report=run && JSON.parse(JSON.stringify(run));
  assert.equal(existsSync(join(dir,"event-rule-1.smt2")),report?.rows[0]?.status==="proved");
  return {report,digest,lines:eventRuleLines(report,digest),file,dir};
}

test("one refusal and a separate proof about all valid requests on this exit",async t=>{
  const {report,digest,lines}=await trial(t);
  assert.deepEqual(checkedRules(report,digest),[]);
  assert.equal(report.status,"analyzed");
  assert.equal(lines.length,3);
  assert.match(lines[2],/when input > 0 .*No typed Sign.turn request from this branch can pass/);
  assert.match(lines[1],/Last input at \d+ ms · Route \d+\./);
  assert.match(lines[0],/Open .*Route .*one SQLite trial, direction L23 blocked Sign.turn/);
  const {refusal}=report.rows[0];
  assert.equal(refusal.prior.tag,"Choosing");
  assert.ok(refusal.inputs.at(-1).event.payload>0);
  assert.equal(refusal.rule.operation,"Sign.turn");
  assert.deepEqual(eventRuleLines(report,digest+"x"),[]);
  refusal.rule.line++;
  assert.deepEqual(eventRuleLines(report,digest),[]);
  const ok=await trial(t,rail.replace("=> n < 0","=> n > 0"));
  assert.equal(checkedRules(ok.report,ok.digest).length,1);
  assert.equal(ok.report.rows[0].refusal,undefined);
});

for (const mutation of ["skips refusal","changes a timer","consumes the input"]) {
  test("a store that "+mutation+" cannot corroborate the model rejection",async t=>{
    const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
    let hits=0;
    proto.dispatchEvent=function(machine,id,event) {
      try { return dispatch.call(this,machine,id,event); }
      catch (e) {
        if (!(e instanceof ContractError)) throw e;
        hits++;
        if (mutation==="skips refusal") return {accepted:true,emits:[],state:this.getState(id).state};
        if (mutation==="changes a timer") this.db.prepare("UPDATE timers SET due_at_ms=due_at_ms+1").run();
        else this.db.prepare("INSERT INTO consumed_events (instance_id,event_id) VALUES (?,?)").run(id,event.eventId);
        throw e;
      }
    };
    try {
      const {report,lines}=await trial(t);
      assert.equal(hits,1);
      assert.equal(report.status,"disagreement",report.error);
      assert.deepEqual(lines,[]);
    } finally { proto.dispatchEvent=dispatch; }
  });
}

test("the short report shows the refused transaction only with its own inputs",async t=>{
  const {file,dir}=await trial(t);
  const out=join(dir,"review");
  const run=spawnSync(bin,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  assert.equal(run.status,1,run.stderr);
  const text=run.stdout;
  assert.match(text,/No typed Sign.turn request from this branch can pass/);
  assert.match(text,/One SQLite trial · Choosing \+ Route \d+ · direction L23 blocked Sign.turn\. Rolled back\./);
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"review");
  assert.equal(text,brief(r,out)+"\n");
  const x=r.evidence.eventRules.rows[0];
  x.refusal.inputs.at(-1).event.payload=-100;
  assert.doesNotMatch(brief(r,out),/blocked Sign.turn|No typed Sign.turn/);
});

test("the saved query checks all exits before the three branch questions",async t=>{
  const {file,dir,report,digest}=await trial(t);
  const [{refusal}]=report.rows;
  const {proof,index,linked}=refusal.conflict;
  assert.equal(index,0);
  assert.deepEqual(linked,["request.lane"]);
  const path=join(dir,proof.file),script=readFileSync(path,"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(proof.expected,["sat","sat","unsat","sat","sat","unsat"]);
  const run=text=>execFileSync("z3",["-in","-smt2"],{input:text,encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(run(script),proof.expected);
  // On the same branch, remove the request-to-input link from the final
  // question. The guard can now pick a negative value independently.
  const broken=script.replaceAll(/\(= x\d+ xg0_\d+\)/g,"true");
  assert.notEqual(broken,script);
  assert.equal(run(broken).at(-1),"sat");
  const plan=inductionPlan(bin,file,digest,{events:true}),p=await enforcedProgram(bin,file);
  const [h]=eventJobs(plan),partition=eventRule(plan,p,h);
  const ask=()=>branchConflict(bin,file,p,plan,h,partition,index,refusal);
  assert.equal(ask().proof.digest,proof.digest);
  delete h.routes[index].sends[0].fields["sent.lane"];
  assert.throws(ask,/Incomplete caller guard fields/);
  plan.digest="different";
  assert.throws(ask,/Different request guard build/);
  refusal.conflict.condition.all[0].op="<";
  assert.deepEqual(eventRuleLines(report,digest),[]);
});

test("do not promote rejected or impossible inputs into an impossible request",async t=>{
  for (const source of [
    rail.replace("Sign.turn(n,","Sign.turn(0 - n,"),
    rail.replace("if n > 0","if n > 0 && n < 0"),
  ]) {
    const {report,lines}=await trial(t,source);
    assert.equal(report.status,"analyzed",report.error);
    assert.equal(report.rows[0].refusal?.conflict,undefined);
    assert.doesNotMatch(lines.join(" "),/No typed/);
  }
});

test("the same operation and state can be reachable from a different exit",async t=>{
  const both=rail.replace("if n > 0","if n != n { stay Choosing } else if n > 0")
    .replace("else { stay Choosing }","else { send Sign.turn(n, timeout: 1s) enter Turning }");
  const {report,lines,file}=await trial(t,both);
  const {conflict}=report.rows[0].refusal;
  assert.equal(conflict.index,1);
  assert.equal(conflict.operation,"Sign.turn");
  assert.match(lines.at(-1),/this branch/);
  const {machine}=await enforcedProgram(bin,file);
  for (const n of [-17,-1,0,1,2,Number.MAX_SAFE_INTEGER]) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"fixture",nowMs:()=>42});
    try {
      db.createInstance(machine,"desk",{});
      const send=()=>db.dispatchEvent(machine,"desk",{kind:"Route",payload:n,eventId:"r"});
      if (n<0) assert.equal(send().state.tag,"Turning");
      else assert.throws(send,ContractError);
      assert.equal(db.db.prepare("SELECT COUNT(*) AS calls FROM outbox").get().calls,Number(n<0));
    } finally { db.close(); }
  }
});

test("link the same immutable argument and compare string literals by value",async t=>{
  const limit=rail.replace("machine Rail uses","machine Rail(limit: Int) uses")
    .replace("if n > 0","if n > limit").replace("=> n < 0","=> n < limit");
  const {report}=await trial(t,limit);
  assert.deepEqual(report.rows[0].refusal.conflict.linked.toSorted(),["context.limit","request.lane"]);
  const text=rail.replaceAll("Int","String").replace("if n > 0",'if n == "blue"').replace("=> n < 0",'=> n == "red"');
  const red=await trial(t,text);
  assert.equal(red.report.rows[0].refusal.conflict.index,0);
  const blue=await trial(t,text.replace('== "red"','== "blue"'));
  assert.equal(checkedRules(blue.report,blue.digest).length,1);
});

test("a second exit has its own evidence even when both sends use the same source line",async t=>{
  const source=rail.replace(/if n > 0 \{[\s\S]+?else \{ stay Choosing \}/,
    "if n > 0 { send Sign.turn(n, timeout: 1s) enter Turning } else { send Sign.turn(0 - n, timeout: 1s) enter Turning }");
  const {report,lines,dir}=await trial(t,source);
  const [{refusal,additionalRefusals}]=report.rows;
  const conflicts=[refusal,...additionalRefusals].map(x=>x.conflict);
  assert.deepEqual(conflicts.map(x=>x.index),[0,1]);
  assert.equal(conflicts[0].line,conflicts[1].line);
  assert.equal(new Set(conflicts.map(x=>x.proof.file)).size,2);
  for (const {proof} of conflicts) {
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(execFileSync("z3",[join(dir,proof.file)],{encoding:"utf8"}).trim().split("\n"),proof.expected);
  }
  assert.equal(lines.filter(s=>s.includes("No typed")).length,2);
});

test("one failed request can coexist with an admitted one, including when admission is rare",async t=>{
  for (const [predicate,accepted] of [["n > 1",2],["n == 978643",978643]]) {
    const {file,report,digest,dir}=await trial(t,rail.replace("=> n < 0","=> "+predicate));
    assert.equal(report.rows[0].refusal?.conflict,undefined);
    assert.doesNotMatch(eventRuleLines(report,digest).join("\n"),/No typed/);
    const {machine}=await enforcedProgram(bin,file);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"partial",nowMs:()=>0});
    try {
      db.createInstance(machine,"desk",{});
      const input=n=>db.dispatchEvent(machine,"desk",{kind:"Route",payload:n,eventId:"caller"});
      assert.throws(()=>input(1),ContractError);
      assert.equal(input(accepted).state.tag,"Turning");
      assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n,1);
    } finally { db.close(); }
    const out=join(dir,"partial");
    const text=execFileSync(bin,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
    assert.match(text,/^ANALYZED/);
    assert.doesNotMatch(text,/No typed Sign.turn/);
  }
});

test("the caller supplies the wrong word even though the two lane names have equal length",async t=>{
  const source=rail.replaceAll("Int","String").replace("if n > 0",'if n == "west"')
    .replace("=> n < 0",'=> n + "-lane" == "east-lane"');
  const {report,lines,dir}=await trial(t,source);
  assert.equal(report.rows[0].refusal.rule.name,"direction");
  const {proof}=report.rows[0].refusal.conflict;
  const script=readFileSync(join(dir,proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(proof.expected.slice(-3),["sat","sat","unsat"]);
  assert.match(lines[0],/one SQLite trial/);
  assert.match(lines.join("\n"),/No typed/);
  const repaired=await trial(t,source.replace("east-lane","west-lane"));
  assert.equal(checkedRules(repaired.report,repaired.digest).length,1);
});

test("a possible but untried word leaves the original refusal intact",async t=>{
  const source=rail.replaceAll("Int","String").replace("if n > 0",'if n != "west"')
    .replace("=> n < 0",'=> n + "-lane" == "east-lane"');
  const {report,lines}=await trial(t,source);
  assert.equal(report.rows[0].refusal.rule.name,"direction");
  assert.equal(report.rows[0].refusal.conflict,undefined);
  assert.match(lines[0],/one SQLite trial/);
  assert.doesNotMatch(lines.join("\n"),/No typed/);
});

const single=rail.replace("Route(Int)","Route(Nat)").replace("if n > 0 {","{").replace(" else { stay Choosing }","");

test("a caller with no choice still needs an admissible send and a real refusal",async t=>{
  const {report,digest,file,dir}=await trial(t,single);
  assert.deepEqual(report.rows,[]);
  const [{refusal,sends,status}]=report.singleExits;
  assert.equal(status,"conflict");
  assert.deepEqual(sends,[{operation:"Sign.turn",line:refusal.conflict.line}]);
  assert.ok(refusal.inputs.at(-1).event.payload>=0);
  assert.equal(refusal.rule.name,"direction");
  const {proof}=refusal.conflict,path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path,"utf8")),proof.digest);
  assert.deepEqual(proof.expected,["sat","unsat","sat","sat","unsat"]);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n"),proof.expected);
  assert.equal(checkedRefusals(report,digest).length,1);
  for (const edit of [r=>r.sends[0].line++,r=>r.refusal.inputs.pop(),r=>r.refusal.conflict.proof.expected.pop()]) {
    const stale=structuredClone(report);
    edit(stale.singleExits[0]);
    assert.deepEqual(eventRuleLines(stale,digest),[]);
  }
  const out=join(dir,"single");
  const run=spawnSync(bin,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  assert.equal(run.status,1,run.stderr);
  assert.equal(JSON.parse(readFileSync(join(out,"report.json"))).status,"review");
  assert.match(run.stdout,/No typed Sign.turn request from this handler can pass/);
  assert.match(run.stdout,/direction .*blocked Sign.turn. Rolled back/);
});

test("a rare admissible value, an unreachable site and an unguarded caller cannot justify review",async t=>{
  const rare=await trial(t,single.replace("n < 0","n == 718219"));
  const unreachable=await trial(t,single.replace("init() => enter Choosing","init() => enter Off")
    .replace(" after 2s => Stop","").replace("on Stop => enter Off",""));
  for (const {report,lines} of [rare,unreachable]) {
    assert.deepEqual(lines,[]);
    assert.equal(report.singleExits[0].status,"open");
    assert.equal(report.singleExplored.stores,0);
  }
  assert.match(rare.report.singleExits[0].reason,/permits a passing/);
  assert.match(unreachable.report.singleExits[0].reason,/fresh start/);
  const {machine}=await enforcedProgram(bin,rare.file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  t.after(()=>store.close());
  store.createInstance(machine,"desk",{});
  assert.equal(store.dispatchEvent(machine,"desk",{kind:"Route",payload:718219}).state.tag,"Turning");
  assert.equal((await trial(t,single.split("contract {")[0])).report,undefined);
});

test("two handlers can use the same operation with different admission outcomes",async t=>{
  const both=rail.replace("Route(Int)","Route(Int) Express").replace("machine Rail uses","machine Rail(limit: Int) uses")
    .replace("on Route(n)","on Express => { send Sign.turn(limit, timeout: 1s) enter Turning } on Route(n)")
    .replace("ignore Route","ignore Route, Express").replace("n < 0","n != limit");
  const {report,digest}=await trial(t,both);
  assert.deepEqual(checkedRules(report,digest).map(r=>r.event),["Route"]);
  const [{event,refusal}]=checkedRefusals(report,digest);
  assert.equal(event,"Express");
  assert.deepEqual(refusal.conflict.linked.toSorted(),["context.limit","request.lane"]);
});

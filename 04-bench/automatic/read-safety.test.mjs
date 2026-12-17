import assert from "node:assert/strict";
import {constants} from "node:buffer";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {readResults,readResultLines} from "../../compiler/bin/model/read-results.mjs";
import {checkedReads,readDispatch,readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {answerLines,answerText,checkedAnswers} from "../../compiler/bin/model/read-answers.mjs";
import {probeRead,readAnswer,ReadMismatch,readFormula} from "../../compiler/bin/model/read-formula.mjs";
import {readArm} from "../../compiler/bin/model/read-structure.mjs";
import {scriptedRun} from "../../compiler/bin/model/scripted-run.mjs";
import {expressionTerm} from "../../compiler/bin/model/decision-rule.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";

import {versions} from "../auto-holdout/museum/variants.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
async function analyze(t,text,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-read-")),file=source??join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  if (!source) writeFileSync(file,text);
  const plan=inductionPlan(gamma,file,undefined,{views:true});
  const report=await readSafety(gamma,file,plan.digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedReads(JSON.parse(JSON.stringify(report)),plan.digest);
  for (const row of rows) for (const arm of row.arms) if (arm.proof) {
    const path=join(dir,arm.proof.file);
    assert.equal(hash(readFileSync(path)),arm.proof.digest);
    const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,["sat","unsat"]);
  }
  const p=await enforcedProgram(gamma,file);
  return {plan,report,rows,p,fresh:await enforcedProgram(gamma,file,p)};
}

// Check the committed envelope, owner-checked runner state and retired
// claim before asking the ordinary generated view for its entire answer.
async function committed(p,init,events,check) {
  await scriptedRun(p,async run=>{
    await run.step({init,atMs:0});
    for (const event of events) await run.step({event,atMs:0});
    const {db}=run.store;
    const env=db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
    assert(!db.isTransaction);
    assert.equal(env.ver,events.length+1);
    assert.equal(env.schema_ver,p.machine.version);
    assert.equal(db.prepare("SELECT status FROM outbox WHERE attempt_id=1").get().status,"Settled");
    const state=run.state();
    assert.deepEqual(state,JSON.parse(env.state_json));
    check(state,run);
  });
}

test("the whole card must validate, even when only the phase is requested",async t=>{
  for (const [version,ok] of [["base",true],["I",false]]) {
    const {rows,report,fresh}=await analyze(t,versions.get(version));
    assert.equal(rows.length,Number(ok));
    assert.equal(report.versions[0].arms.length,7);
    if (ok) assert(rows[0].arms.every(a=>a.proof && a.evidence.helpers.includes("card")));
    await committed(fresh,{accession:"abc",lender:"Museum A",borrower:"Gallery B"},[
      {kind:"Decision",payload:{curator:true,conservator:true}},
      {kind:"HandedOver"},{kind:"Reading",payload:{humidity:61}},
      {kind:"CheckedIn",payload:{receipt:"124"}},
      {kind:"Lab.lookup::Found",payload:{sound:true,sealIntact:true},attemptId:1,claimGen:1},
    ],state=>{
      assert.deepEqual(state,{tag:"Referred",value:{custodian:"Museum A",peak:61}});
      if (ok) assert.deepEqual(fresh.views.v1(state),{phase:"staff review",custodian:"Museum A",excess:1});
      else assert.throws(()=>fresh.views.v1(state),/card.result.excess/);
    });
  }
});

const scale=`module Scale
version 1
type Panel { phase: String, units: Nat }
fn display(n: Nat) -> Panel {
  let probe = if n < 9007199254740991 { n + 1 } else { n }
  Panel { phase: "available", units: n }
}
external Lab { send readonly weigh(timeout: Duration) -> Seen(Nat) | TimedOut }
states v1 { Waiting terminal Done(Nat) }
machine Scale uses Lab {
  init() => { send Lab.weigh(timeout: 3s) enter Waiting }
  state Waiting {
    on Lab.weigh::Seen(n) => enter Done(n)
    on Lab.weigh::TimedOut => enter Done(0)
  }
}
view v1 -> Panel {
  Waiting => Panel { phase: "waiting", units: 0 }
  Done(n) => display(n)
}
view v2 -> String { Waiting => "waiting" Done => "available" }`;

const seen=payload=>[{kind:"Lab.weigh::Seen",attemptId:1,claimGen:1,payload}];

test("the active branch, discarded calculations and final validator are independent obligations",async t=>{
  const max=Number.MAX_SAFE_INTEGER;
  for (const [source,value,error] of [
    [scale,max],
    [scale.replace("if n < 9007199254740991 { n + 1 } else { n }","n + 1"),max,/safe integer/],
    [scale.replace("=> display(n)","=> display(n - 1)"),0,/display.n/],
    [scale.replace("type Panel { phase: String, units: Nat }",
      "type Nonzero = Nat where self > 0\ntype Panel { phase: String, units: Nonzero }")
      .replace("units: 0","units: 1"),0,/Refinement check failed for Nonzero/],
    [scale.replace("display(n)\n}","Panel { phase: \"available\", units: n - 1 }\n}"),0,/view v1.result.units/],
  ]) {
    const {rows,fresh}=await analyze(t,source);
    assert.deepEqual(rows.map(v=>v.view),error?["v2"]:["v1","v2"]);
    await committed(fresh,{},seen(value),state=>{
      assert.deepEqual(state,{tag:"Done",value});
      assert.equal(fresh.views.v2(state),"available");
      if (error) assert.throws(()=>fresh.views.v1(state),error);
      else assert.deepEqual(fresh.views.v1(state),{phase:"available",units:max});
    });
  }
});

test("report the actual answer, including a legal constant substituted for a copy",async t=>{
  for (const [expression,answer] of [["n",53],["1",1],["n / 3",17]]) {
    const {plan,report,fresh}=await analyze(t,scale.replace("units: n }","units: "+expression+" }"));
    const [v]=checkedAnswers(report,plan.digest);
    const {formula,probes}=v.arms.find(a=>a.state==="Done").evidence;
    assert(probes.count>1);
    await committed(fresh,{},seen(53),state=>{
      const wanted={phase:"available",units:answer};
      assert.deepEqual(readAnswer(formula,state),wanted);
      assert.deepEqual(fresh.views.v1(state),wanted);
    });
    const viewText=answerLines(report,plan.digest).join("\n");
    const term=expression==="n"?"saved":expression==="1"?"1":"trunc(saved / 3)";
    assert(viewText.includes('Done → { phase = "available", units = '+term+' }'),viewText);
  }
});

test("a changed host answer, damaged account or oversized expansion cannot back a value",async t=>{
  const {plan,report,fresh}=await analyze(t,scale);
  const v=report.versions[0],arm=v.arms.find(a=>a.state==="Done");
  const {formula}=arm.evidence;
  for (const v1 of [()=>({phase:"available",units:42}),()=>{throw Error("lost read");}]) {
    const changed={...fresh,views:{...fresh.views,v1}};
    assert.throws(()=>probeRead(changed,"v1","Done",formula),ReadMismatch);
  }
  for (const edit of [x=>x.formula.record.pop(),x=>x.probes.count++,x=>x.probes.example.actual.units++]) {
    const stale=structuredClone(report);
    edit(stale.versions[0].arms.find(a=>a.state==="Done").evidence);
    assert.deepEqual(answerLines(stale,plan.digest),[]);
  }
  assert.deepEqual(checkedAnswers(report,"wrong build"),[]);
  let v0={literal:""};
  for (let i=0;i<30;i++) v0={join:[v0,v0]};
  assert.equal(readFormula(v0,new Map()),undefined);
});

test("a changed dispatcher, dropped arm, stale evidence or wrong owner cannot supply a read",async t=>{
  const {plan,report,p,fresh}=await analyze(t,scale);
  const [v]=plan.viewReads.views;
  const changed={...fresh,views:{...fresh.views,v1:()=>{throw Error("host changed");}}};
  assert.throws(()=>readDispatch(v,report.states,p,changed));
  assert.throws(()=>readDispatch({...v,arms:v.arms.slice(1)},report.states,p,fresh));
  assert.throws(()=>readDispatch({...v,result:"String"},report.states,p,fresh));
  assert.deepEqual(checkedReads(report,"stale"),[]);
  const copy=structuredClone(report);
  copy.versions[0].arms[1].evidence.checks++;
  assert.deepEqual(checkedReads(copy,plan.digest),[]);
  report.versions[0].arms.pop();
  assert.deepEqual(checkedReads(report,plan.digest),[]);
  await committed(fresh,{},seen(4),(state,run)=>{
    assert.throws(()=>changed.views.v1(state),/host changed/);
    run.store.db.prepare("UPDATE machine_owners SET machine_name='Other' WHERE instance_id='sample'").run();
    assert.throws(()=>run.state(),/different machine/);
  });
});

const names=`module Names
version 1
type Name { first: String, last: String }
external Lab { send readonly weigh(timeout: Duration) -> Seen(Name) | TimedOut }
states v1 { Waiting terminal Done(Name) terminal Missing }
machine Names uses Lab {
  init() => { send Lab.weigh(timeout: 3s) enter Waiting }
  state Waiting {
    on Lab.weigh::Seen(n) => enter Done(n)
    on Lab.weigh::TimedOut => enter Missing
  }
}
view v1 -> String {
  Waiting => "waiting"
  Missing => "?"
  Done(n) => "Mr " + n.first + " " + n.last
}`;

test("the saved ticket and the conditional display disagree after a real crew reply",async t=>{
  const init={serial:"C17",firstYard:"A"}, ticket="Ticket/雪";
  const events=[{eventId:"n",kind:"Notice",payload:{number:7}},
    {kind:"Crew.dispatch::Issued",attemptId:1,claimGen:1,payload:ticket}];
  for (const [source,display,expression] of [
    [sources.original,ticket,"saved.ticket"],
    [sources.de46,"Order on file",'("No orders" if saved.latest = 0, else "Order on file")'],
  ]) {
    const {rows,plan,report,fresh}=await analyze(t,source);
    const {formula}=rows[0].arms.find(a=>a.state==="Ready").evidence;
    assert.equal(answerText(formula),expression);
    assert(answerLines(report,plan.digest).includes("  Ready → "+expression));
    assert.equal(readAnswer(formula,{tag:"Ready",value:{latest:0,yard:"A",ticket:"No orders"}}),"No orders");
    await committed(fresh,init,events,state=>{
      assert.deepEqual(state,{tag:"Ready",value:{latest:7,yard:"A",ticket}});
      assert.equal(fresh.views.v1(state),display);
      assert.equal(readAnswer(formula,state),display);
    });
    if (formula.calc) {
      const swapped={...fresh,views:{v1:state=>state.value.ticket}};
      assert.throws(()=>probeRead(swapped,"v1","Ready",formula),ReadMismatch);
      formula.calc[3]="unexpected";
      assert.deepEqual(checkedAnswers({...report,versions:rows},plan.digest),[]);
    }
  }
});

test("a choice of text can compare atoms without turning them into numbers",async t=>{
  const select='if n.first == "" { n.last } else { if n.first == "0" { "one" } else { n.first } }';
  const source=names.replace('"Mr " + n.first + " " + n.last',select);
  const {rows,fresh}=await analyze(t,source);
  const {formula}=rows[0].arms.find(a=>a.state==="Done").evidence;
  for (const [first,last,wanted] of [["","0","0"],["0","🎈","one"],["❄","0","❄"],["","",""]])
    await committed(fresh,{},seen({first,last}),state=>{
      assert.equal(fresh.views.v1(state),wanted);
      assert.equal(readAnswer(formula,state),wanted);
    });
  const choice=["ite",true,"x","y"], choices=["x","y"];
  assert.throws(()=>expressionTerm({},choice,choices,[]),/unsupported/);
  for (const expr of [["<",choice,choice],["+",choice,choice],["=",choice,0],["ite",true,"x",1]])
    assert.throws(()=>expressionTerm({},expr,choices,[],{textChoice:true}),/unsupported/);
});

test("a guard on selected text cannot hide an unsafe calculation in an active branch",async t=>{
  const source=scale.replace('  let probe = if n < 9007199254740991 { n + 1 } else { n }',
    '  let label = if n == 0 { "none" } else { "some" }\n  let probe = if label == "none" { n } else { n - 1 }')
    .replace('phase: "available", units: n','phase: label, units: probe');
  for (const mistake of [false,true]) {
    const {rows,fresh}=await analyze(t,mistake?source.replace('label == "none"','label == "some"'):source);
    assert.deepEqual(rows.map(r=>r.view),mistake?["v2"]:["v1","v2"]);
    await committed(fresh,{},seen(0),state=>{
      if (mistake) assert.throws(()=>fresh.views.v1(state),/units/);
      else assert.deepEqual(fresh.views.v1(state),{phase:"none",units:0});
    });
  }
});

test("every intermediate text join must fit using distinct serialized leaves",async t=>{
  const {rows,fresh}=await analyze(t,names);
  const joins=rows[0].arms.find(a=>a.state==="Done").evidence.joins;
  const overhead=JSON.stringify({tag:"Done",value:0}).length-1;
  assert.deepEqual(joins.map(j=>j.fixed),[3,4,4]);
  assert(joins.every(j=>j.overhead===overhead && j.limit===constants.MAX_STRING_LENGTH));
  assert.deepEqual(joins.at(-1).paths,["saved.first","saved.last"]);
  const value={first:'A"\nβ',last:"🎈\u0000B"};
  await committed(fresh,{},seen(value),(state,run)=>{
    const text=fresh.views.v1(state);
    assert.equal(text,"Mr "+value.first+" "+value.last);
    const {formula}=rows[0].arms.find(a=>a.state==="Done").evidence;
    assert.equal(readAnswer(formula,state),text);
    assert.equal(answerText(formula),'"Mr " + saved.first + " " + saved.last');
    const raw=run.store.db.prepare("SELECT state_json FROM envelopes WHERE id='sample'").get();
    assert(text.length<=raw.state_json.length);
  });
  const repeated=await analyze(t,names.replace("n.last","n.first"));
  assert.equal(repeated.rows.length,0);
  for (const delta of [0,1]) {
    const edited=names.replace("Mr ","z".repeat(overhead-1+delta));
    const r=await analyze(t,edited);
    assert.equal(r.rows.length,1-delta);
  }
});

test("exhaustive stored variants and every optional payload are checked",async t=>{
  const {plan,rows,p}=await analyze(t,undefined,join(import.meta.dirname,"../exp4-payments/payout.gamma"));
  assert.equal(rows.length,2);
  const current=rows.find(v=>v.view==="v2").arms.find(a=>a.state==="Returned");
  const payment={tag:"Returned",value:{tag:"Paid",value:{operation:"id",posting:"bank",entry:"ledger"}}};
  const some=value=>({tag:"Some",value});
  p.machine.protocol.state(p.machine.version,payment);
  const result=readAnswer(current.evidence.formula,payment);
  assert.deepEqual(result,{status:"Paid",receipt:some("bank"),entry:some("ledger")});
  assert.deepEqual(p.views.v2(payment),result);
  assert.match(answerText(current.evidence.formula),/entry = Some\(saved.value.entry\)/);
  assert.deepEqual(current.evidence.matches[0].tags.toSorted(),["Cancelled","Declined","Paid"]);
  const view=plan.viewReads.views.find(v=>v.view==="v2"),arm=view.arms.find(a=>a.state==="Returned");
  for (const edit of [
    xs=>xs.pop(),
    xs=>xs.find(([tag])=>tag==="Paid")[2][1].pop(),
    xs=>xs.find(([tag])=>tag==="Paid")[2][1].find(([field])=>field==="entry")[1].pop(),
  ]) {
    const bad=structuredClone(arm);
    edit(bad.body[2]);
    assert.throws(()=>readArm(p.layout,p.machine.version,plan.viewReads.functions,view,bad));
  }
});

test("a well-typed second view does not make an unrelated field of the first view readable",async t=>{
  const broken=scale.replace("Done(n) => display(n)",'Done(n) => Panel { phase: "available", units: n + 1 }');
  const {plan,report,p}=await analyze(t,broken);
  const d=plan.digest;
  const coverage=countReplies(plan,p,{});
  const result=readResults(report,coverage,d);
  assert.deepEqual(result.views,["v2"]);
  assert.equal(result.open[0].view,"v1");
  assert.equal(result.open[0].state,"Done");
  const {replies}=result;
  assert.ok(replies.answers>replies.covered);
  assert.equal(replies.covered,coverage.answers.filter(a=>a.method!=="open" && a.field==="v2").length);
  assert.ok(replies.covered>0);
  assert.ok(readResultLines(report,coverage,d).some(l=>l.includes("v1 in Done")));
  const bad=structuredClone(coverage);
  bad.answers.pop();
  assert.equal(readResults(report,bad,d).replies,undefined);
  for (const edit of [r=>r.versions.shift(),r=>r.states.pop(),r=>r.limits="",r=>r.versions[1].view="v3"]) {
    const stale=structuredClone(report);
    edit(stale);
    assert.deepEqual(readResultLines(stale,coverage,d),[]);
  }
});

test("one file explains which reply fields have a proof for the whole read",t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-readable-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(import.meta.dirname,"../sprint/packet/baseline.gamma"),out=join(dir,"out");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8"});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const result=readResults(e.readSafety,e.replyCoverage,e.currentInduction.digest);
  assert.deepEqual(result.replies,{questions:12,answers:12,covered:12,reads:4,coveredReads:4});
  assert.equal(result.open.length,0);
  assert.equal(result.states,5);
  assert.equal(checkedAnswers(e.readSafety,e.currentInduction.digest).length,1);
  assert.match(text,/Posted → \{ status = "Posted", attempt = saved.attempt, millis = saved.millis \}/);
  assert.match(text,/validated examples, possibly unreachable/);
  assert.match(text,/12 of 12 answered reply fields have a proof for the entire read/);
});

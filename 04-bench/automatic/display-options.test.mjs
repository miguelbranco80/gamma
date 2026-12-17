// Independent board expectations and SQLite reads. No fixture, history or
// guessed reachability is a premise of the structural check.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {displayOptions,optionLines} from "../../compiler/bin/model/display-options.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {publicCopies} from "../../compiler/bin/model/public-copies.mjs";
import {trace} from "../tint/bench.mjs";
import {cases} from "../tint/cases.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=name=>readFileSync(join(import.meta.dirname,"../tint",name),"utf8");
const tint=read("tint.gamma");
const edit=JSON.parse(read("edits.json")).find(e=>e.id==="9609ffcbbdd7");

function fixture(t,text,complete=true) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-options-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,text);
  const out=join(dir,"control");
  const {status,projection}=JSON.parse(execFileSync(gamma,["verify",file,"--automatic","--json","--out",out],
    {encoding:"utf8",timeout:60000,maxBuffer:16<<20}));
  assert.equal(status,"analyzed");
  const {digest}=inductionPlan(gamma,file);
  const report=displayOptions(gamma,file,digest,projection);
  assert.equal(report.status,"analyzed",report.error);
  if (complete) for (const row of report.rows) assert.equal(row.status,"proved",row.reason);
  return {file,dir,digest,projection,report,out};
}

const some=value=>({tag:"Some",value});
const none={tag:"None"};
const row=(report,name)=>report.rows.find(r=>r.field===name);

async function counter({dir,file,digest,report},cleared) {
  const built=await compile(gamma,file);
  assert.equal(built.digest,digest);
  const {createTint,tintViews}=built.bindings;
  const id="batch", batch="Lot-58", chip="Cobalt";
  const measured=(daylight,shop)=>({tag:"Measured",value:{batch,chip,calibrated:true,daylight,shop}});
  const replies=[{tag:"Missing"},measured(7,49),measured(0,0)];
  const externals={Meter:{async read(request) {
    assert.deepEqual(request,{batch,chip});
    return replies.shift();
  }}};
  const open=()=>createTint({db:join(dir,"counter.db"),externals});
  let client=open();
  function see(key,tag,stage,code,worst) {
    const raw=client.store.db.prepare("SELECT state_json FROM envelopes WHERE id=?").get(key);
    const state=JSON.parse(raw.state_json);
    assert.equal(state.tag,tag);
    assert.deepEqual(client.get(key).state,state);
    const actual=tintViews.v1(state);
    assert.deepEqual(actual,{stage,chip:code,worst});
    for (const field of ["chip","worst"]) {
      const c=row(report,"v1."+field).cases.find(c=>c.state===tag);
      const value=c.source?.split(".").slice(1).reduce((x,k)=>x[k],state.value);
      assert.deepEqual(c.tag==="Some" ? some(value) : none,actual[field]);
    }
    return state;
  }
  try {
    client.create(id,{batch,tolerance:31});
    see(id,"Ready","Ready",none,none);
    for (const [eventId,state,stage,worst] of [
      ["first","Retry","Try again",none],["second","Retint","Retint",some(49)],
      ["third","SignOff","Sign off",some(0)],
    ]) {
      client.scan(id,{chip},{eventId});
      see(id,"Measuring","Measuring",some(chip),none);
      await client.runner.pump(id);
      see(id,state,stage,some(chip),worst);
    }
    assert.equal(replies.length,0);
    client.release(id,{chip},{eventId:"release"});
    const released=()=>see(id,"Released","Released",some(chip),cleared ? none : some(0));
    assert.deepEqual(released().value,{chip,worst:0});
    await client.close();
    client=open();
    assert.deepEqual(released().value,{chip,worst:0});
    client.create("other",{batch,tolerance:31});
    client.discard("other",{eventId:"discard"});
    see("other","Discarded","Discarded",none,none);
  } finally {await client.close();}
  return built.bindings;
}

test("the release edit changes only the board, including for a saved zero after restart",async t=>{
  const old=fixture(t,tint), next=fixture(t,tint.replace(edit.from,edit.to));
  const rules=({report})=>report.rows.map(r=>r.cases.map(c=>[c.state,c.tag,c.source]));
  const expected=rules(old);
  assert.deepEqual(expected[1].find(([s])=>s==="Released"),["Released","Some","saved.worst"]);
  expected[1].find(c=>c[0]==="Released").splice(1,2,"None",undefined);
  assert.deepEqual(rules(next),expected);
  for (const f of [old,next]) {
    const [line]=optionLines(f.report,f.digest,true);
    assert(line.length<=126);
    assert.match(line,/successful reads .*v1\.worst = Some\(saved\.worst\)/);
    assert.equal(line.includes("Retint/SignOff/Released"),f===old);
    assert.equal(line.includes("Retry/Released/Discarded"),f===next);
    const out=join(f.dir,"review");
    const text=execFileSync(gamma,["review",f.file,"--brief","--out",out],{encoding:"utf8",timeout:120000});
    assert(text.includes(line),text);
    const saved=JSON.parse(readFileSync(join(out,"report.json")));
    assert.deepEqual(saved.evidence.displayOptions,f.report);
    saved.evidence.displayOptions.digest="stale";
    assert(!brief(saved,out).includes(line));
  }
  const base=await counter(old,false);
  await counter(next,true);
  // The existing host control accidentally treats a real zero as missing.
  const fault=await trace(base,join(old.dir,"host.db"),cases.zero,"zero");
  assert.equal(fault.length,3);
  assert.deepEqual(cases.zero[2].want.board,["Sign off","Slate-A",0]);
  assert.deepEqual(fault.at(-1).board,["Sign off","Slate-A",null]);
  assert.deepEqual(optionLines(old.report,next.digest),[]);
  const stale=displayOptions(gamma,next.file,next.digest,old.projection);
  assert.equal(stale.status,"unverified");
  assert.deepEqual(optionLines(stale,next.digest),[]);
});

const kiosk=`module Kiosk
version 1
type Job { public_code: String, account: String }
type Lookup = Printed(Job) | Missing | Declined
type Label { tag: String, receipt_code: Option<String> }
event { Print }
states v1 { Holding(Job) terminal Returned(Lookup) terminal Never }
machine Kiosk(code: String) {
  init() => enter Holding(Job { public_code: code, account: "private" })
  state Holding(job) { on Print => enter Returned(Printed(job)) }
}
view v1 -> Option<String> {
  Holding(row) => Some(row.public_code)
  Returned(done) => match done {
    Printed(item) => Some(item.public_code)
    Missing => None
    Declined => None
  }
  Never => Some("")
}
view v2 -> Label {
  Holding(row) => Label { tag: "Some", receipt_code: Some(row.public_code) }
  Returned => Label { tag: "None", receipt_code: None }
  Never => Label { tag: "None", receipt_code: None }
}`;

test("use all declared states and enum cases, never a string field named tag",async t=>{
  const {file,digest,report,projection}=fixture(t,kiosk);
  assert.deepEqual(report.rows.map(r=>r.field),["v1","v2.receipt_code"]);
  assert.deepEqual(row(report,"v1").cases.map(c=>[c.state,c.variant,c.tag,c.source??c.literal]),[
    ["Holding",null,"Some","saved.public_code"],
    ["Returned","Declined","None",undefined],["Returned","Missing","None",undefined],
    ["Returned","Printed","Some","saved.value.public_code"],["Never",null,"Some",""],
  ]);
  const {bindings:{kioskViews}}=await compile(gamma,file);
  const state={tag:"Holding",value:{publicCode:"Ticket-7",account:"private"}};
  assert.deepEqual(kioskViews.v2(state),{tag:"Some",receiptCode:some("Ticket-7")});
  // Never has no incoming transition. A read of a supplied snapshot is
  // still covered. Changing only this arm leaves every view copy intact.
  assert.deepEqual(kioskViews.v1({tag:"Never"}),some(""));
  writeFileSync(file,kiosk.replace('Never => Some("")',"Never => None"));
  const plan=inductionPlan(gamma,file);
  assert.deepEqual(plan.viewCopies,projection.viewCopies);
  assert.equal(displayOptions(gamma,file,digest,projection).status,"unverified");
  const stale=displayOptions(gamma,file,plan.digest,projection);
  assert.equal(row(stale,"v1").status,"open");
  assert.equal(row(stale,"v2.receipt_code").status,"proved");
  projection.views["v1.tag"].Never="None";
  assert.equal(row(displayOptions(gamma,file,plan.digest,projection),"v1").status,"proved");
});

test("reject partial and contradictory tables, changed proof data and opaque payloads",t=>{
  const {file,digest,report,projection}=fixture(t,kiosk);
  for (const alter of [
    x=>delete x.Never, x=>delete x.Returned.Missing, x=>x.Returned.Other="None",
    x=>x.Returned.Printed="None", x=>x.Returned.Missing="Some", x=>x.Holding="Unexpected",
  ]) {
    const broken=structuredClone(projection);
    alter(broken.views["v1.tag"]);
    const result=displayOptions(gamma,file,digest,broken);
    assert.equal(row(result,"v1").status,"open");
    assert.equal(optionLines(result,digest).length,1);
  }
  for (const alter of [
    r=>r.cases.pop(), r=>r.cases[0].source="saved.account", r=>r.cases.at(-1).literal="other",
    r=>r.cases[0].tag="None", r=>r.proof.evidence="invalid", r=>delete r.proof,
  ]) {
    const broken=JSON.parse(JSON.stringify(report));
    alter(row(broken,"v1"));
    assert.deepEqual(optionLines(broken,digest),optionLines(report,digest).slice(1));
  }
  // An arbitrary Some expression is present but lacks a direct origin.
  writeFileSync(file,kiosk.replace("Some(item.public_code)",'Some(item.public_code + "!")'));
  const plan=inductionPlan(gamma,file);
  const result=displayOptions(gamma,file,plan.digest,{...projection,viewCopies:plan.viewCopies});
  assert.equal(row(result,"v1").status,"open");
  assert.match(row(result,"v1").reason,/payload source/);
});

test("all 216 combinations of six expressions in three states",async t=>{
  const choices=["None","Some(0)","Some(x.left)","Some(x.right)","Some(x.left + 1)",
    "if x.left == 0 { None } else { Some(x.left) }"];
  const fields=Array.from({length:216},(_,i)=>[Math.floor(i/36),Math.floor(i/6)%6,i%6]);
  const states=["A","B","C"];
  const arm=(s,i)=>s+"(x) => Screen { "+fields.map((f,j)=>"f"+j+": "+choices[f[i]]).join(", ")+" }";
  // Every snapshot mixes literal, copied, computed and conditional fields.
  const {file,projection,report}=fixture(t,`module Grid
version 1
type Pair { left: Int, right: Int }
type Screen { ${fields.map((_,j)=>"f"+j+": Option<Int>").join(", ")} }
event { Finish }
states v1 { A(Pair) terminal B(Pair) terminal C(Pair) }
machine Grid(choice: Bool) {
  init() => enter A(Pair { left: 0, right: 99 })
  state A(x) { on Finish => { if choice { enter B(x) } else { enter C(x) } } }
}
view v1 -> Screen { ${states.map(arm).join("\n")} }`);
  const field=["field","saved.left","number"];
  const answers=[none,{tag:"Some",literal:0},{tag:"Some",source:"saved.left"},
    {tag:"Some",source:"saved.right"},{tag:"Some",formula:["+",field,1]},
    {tag:"Conditional",present:["not",["=",field,0]],source:"saved.left"}];
  for (const [j,parts] of fields.entries()) {
    const r=row(report,"v1.f"+j);
    assert.deepEqual(r.cases.map(({line,...c})=>c),
      parts.map((p,i)=>({state:states[i],variant:null,...answers[p]})));
  }
  const lines=optionLines(report,report.digest);
  assert.equal(lines.length,216);
  assert.match(lines[172],/Some\(saved.left \+ 1\) in every state/);
  assert.match(lines[215],/Some\(saved.left\) if saved.left ≠ 0, else None/);
  const {bindings:{gridViews}}=await compile(gamma,file);
  const audit=publicCopies(projection), stats={};
  for (const [i,tag] of states.entries()) for (const [left,right] of [[1,2],[0,-3],[-8,0],[3,3]]) {
    const state={tag,value:{left,right}}, screen=gridViews.v1(state);
    const want=[none,some(0),some(left),some(right),some(left+1),left===0 ? none : some(left)];
    for (const [j,parts] of fields.entries()) assert.deepEqual(screen["f"+j],want[parts[i]]);
    assert.equal(audit({frame:{state},observation:{views:{v1:screen}}},stats),undefined);
  }
  assert.deepEqual(stats.viewOptionExpressions,{comparisons:864,byRow:Array(216).fill(4)});
});

const shelf=`module Shelf
version 1
type Stock { piece_count: Int, sold_count: Int }
event { Finish }
states v1 { Open(Stock) terminal Closed(Stock) terminal Archived(Stock) }
machine Shelf(count: Int) {
  init() => enter Open(Stock { piece_count: count, sold_count: 0 })
  state Open(x) { on Finish => enter Closed(x) }
}
view v1 -> Option<Int> {
  Open(x) => if x.piece_count == 0 { None } else { Some(x.sold_count) }
  Closed(x) => if x.piece_count >= 0 { Some(x.piece_count + 1) } else { None }
  Archived(x) => if x.piece_count < 1 { Some(x.piece_count + 1) } else { None }
}`;

test("a guard can hide a saved zero, and availability depends on which expression runs",async t=>{
  const {dir,file,projection,digest,report}=fixture(t,shelf);
  // There is no constant tag in any state and no unconditional copy.
  assert.deepEqual(projection.views,{v1:{}});
  assert.deepEqual(projection.viewCopies,[]);
  assert.match(optionLines(report,digest)[0],/Some\(saved.sold_count\) if saved.piece_count ≠ 0/);
  const built=await compile(gamma,file);
  assert.equal(built.digest,digest);
  const {createShelf,shelfViews}=built.bindings;
  const audit=publicCopies(projection);
  const check=(state,v1)=>audit({frame:{state},observation:{views:{v1}}},{});
  const open=()=>createShelf({db:join(dir,"shelf.db")});
  let db=open();
  function read(id,want) {
    const raw=db.store.db.prepare("SELECT state_json FROM envelopes WHERE id=?").get(id);
    const state=JSON.parse(raw.state_json);
    assert.equal(state.value.soldCount,0);
    assert.deepEqual(shelfViews.v1(state),want);
    assert.equal(check(state,want),undefined);
    return state;
  }
  try {
    db.create("empty",{count:0});
    db.create("full",{count:7});
    read("empty",none);
    read("full",some(0));
    await db.close();
    db=open();
    const full=read("full",some(0));
    const empty=read("empty",none);
    // A host dropping zero and a missing guard input are both failures.
    const broken=shelfViews.v1(full).value || none;
    assert.deepEqual(check(full,broken).expected,some(0));
    assert.deepEqual(check(empty,undefined).actual,{absent:true});
    delete empty.value.pieceCount;
    assert.deepEqual(check(empty,none).expected,{unavailable:true});
    db.finish("full",{eventId:"done"});
    read("full",some(8));
  } finally {await db.close();}
  const max={pieceCount:Number.MAX_SAFE_INTEGER,soldCount:0};
  const closed={tag:"Closed",value:max}, archived={tag:"Archived",value:max};
  assert.throws(()=>shelfViews.v1(closed),{name:"ArithmeticError"});
  assert.deepEqual(check(closed,none).expected,{unavailable:true});
  // No incoming transition. The untaken offset would overflow here.
  assert.deepEqual(shelfViews.v1(archived),none);
  assert.equal(check(archived,none),undefined);
});

test("ordinary changes to guard and payload keep the tag table but break the archived replay",async t=>{
  const {file,out,projection,digest,report}=fixture(t,shelf);
  const good=await crosscheck(gamma,file,out);
  assert.equal(good.status,"sampled",good.error);
  const [a,b,c]=good.explored.viewOptionExpressions.byRow;
  assert(a>0 && b>0 && c===0);
  for (const [from,to] of [["== 0","!= 0"],["Some(x.sold_count)","Some(x.piece_count)"],["+ 1","- 1"]]) {
    writeFileSync(file,shelf.replace(from,to));
    const plan=inductionPlan(gamma,file);
    assert.notEqual(plan.digest,digest);
    assert.deepEqual(plan.viewCopies,projection.viewCopies);
    assert.deepEqual(optionLines(report,plan.digest),[]);
    for (const d of [digest,plan.digest]) {
      const stale=displayOptions(gamma,file,d,projection);
      assert.equal(stale.status,"unverified");
      assert.deepEqual(optionLines(stale,d),[]);
    }
    const changed=await crosscheck(gamma,file,out);
    assert.equal(changed.status,"disagreement",changed.error);
    assert.equal(changed.disagreement.check,"view-option");
    assert(changed.disagreement.replayed);
  }
});

test("missing constructors, opaque arms, ambiguous copies and stale formulas stay open",t=>{
  const {file,digest,projection,report}=fixture(t,shelf);
  for (const alter of [
    p=>delete p.views.v1, p=>p.views["v1.tag"]={Open:"None"}, p=>p.viewOptionExpressions.pop(),
    p=>p.viewOptionExpressions[0].present[1][2]=5, p=>p.viewOptionExpressions[1].formula[2]=2,
    p=>p.viewCopies.push({view:"v1",state:"Open",variant:null,to:["value"],from:["sold_count"]}),
  ]) {
    const p=structuredClone(projection);
    alter(p);
    assert.deepEqual(optionLines(displayOptions(gamma,file,digest,p),digest),[]);
  }
  for (const alter of [
    c=>c[0].source="saved.piece_count", c=>c[0].present[1][0]="distinct",
    c=>delete c[0].present, c=>c[1].formula[2]=0,
  ]) {
    const copy=structuredClone(report);
    alter(copy.rows[0].cases);
    assert.deepEqual(optionLines(copy,digest),[]);
  }
  for (const unknown of [
    "if x.piece_count == 0 { None } else { Some(x.sold_count * 2) }",
    "if x.piece_count == 0 { Some(1) } else { Some(x.sold_count) }",
    "if x.piece_count == 0 { None } else { let x = 9 Some(x) }",
  ]) {
    const f=fixture(t,shelf.replace(/if x\.piece_count == 0.*/,unknown),false);
    assert.equal(row(f.report,"v1").status,"open");
    assert.deepEqual(optionLines(f.report,f.digest),[]);
  }
});

test("all numeric comparisons in either direction preserve false, zero and empty payloads",async t=>{
  const comparisons=[
    ["==",x=>x===1],["!=",x=>x!==1],["<",x=>x<1],["<=",x=>x<=1],[">",x=>x>1],[">=",x=>x>=1],
  ];
  const payloads=[
    ["Int","p.held",x=>x.held],["Int","p.held + 5",x=>x.held+5],["Int","p.held - 7",x=>x.held-7],
    ["Int","0",()=>0],["Bool","false",()=>false],["String",'""',()=>""],["String","p.label_text",x=>x.labelText],
  ];
  const fields=[];
  for (const [op,test] of comparisons) for (const reverse of [true,false]) {
    for (const [type,expr,get] of payloads) {
      const choices=["None","Some("+expr+")"];
      if (!reverse) choices.reverse();
      fields.push({key:"v_"+fields.length,type,
        answer:"if p.count "+op+" 1 { "+choices.join(" } else { ")+" }",
        expected:p=>test(p.count)!==reverse ? some(get(p)) : none});
    }
  }
  const arm=fields.map(f=>f.key+": "+f.answer).join(", ");
  const {file,projection,report}=fixture(t,`module Audit
version 1
type Data { count: Int, held: Int, label_text: String }
type Screen { ${fields.map(f=>f.key+": Option<"+f.type+">").join(", ")} }
event { Finish }
states v1 { A(Data) terminal B(Data) }
machine Audit(count: Int) {
  init() => enter A(Data { count: count, held: 0, label_text: "a" })
  state A(x) { on Finish => enter B(x) }
}
view v1 -> Screen { A(p) => Screen { ${arm} } B(p) => Screen { ${arm} } }`);
  assert.equal(optionLines(report,report.digest).length,84);
  const {bindings:{auditViews}}=await compile(gamma,file);
  const check=publicCopies(projection), stats={};
  for (const count of [Number.MIN_SAFE_INTEGER,-1,0,1,2,Number.MAX_SAFE_INTEGER]) {
    for (const tag of ["A","B"]) for (const held of [-6,0,7]) {
      const value={held,count,labelText:"✓🍋"}, state={tag,value}, v1=auditViews.v1(state);
      for (const [i,f] of fields.entries()) assert.deepEqual(v1["v"+i],f.expected(value));
      assert.equal(check({frame:{state},observation:{views:{v1}}},stats),undefined);
    }
  }
  assert.equal(stats.viewOptionExpressions.comparisons,3024);
});

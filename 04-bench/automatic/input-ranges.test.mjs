import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {ArithmeticError,ProtocolError,RefinementError} from "@gamma/runtime";
import {checkedInputRanges,inputRanges,inputRangeLines} from "../../compiler/bin/model/input-ranges.mjs";
import {launchIntervals} from "../../compiler/bin/model/launch-intervals.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {fixture as host} from "./recovery-fixture.mjs";

const range=(fields,types="")=>`module Readings
version 1
${types}
event { Reading { ${fields} } Stop }
states v1 { Ready terminal Done }
machine Readings {
  init() => enter Ready
  state Ready {
    ignore Reading
    on Stop => enter Done
  }
}`;
const bounded=range("new_value: Option<Level>, label: Label",`
type Label = String where self == "unusual label"
type Raw = Int where self >= -2 && self <= 7
fn ok(x: Int) -> Bool { let unused = 1 / (x - 3) true }
type ReadingLevel = Raw where self != 0 && ok(self)
type Level = ReadingLevel`);

async function inspect(t,text) {
  const {file,dir}=fixture(t,text), {bindings,digest}=await compile(gamma,file);
  const raw=await inputRanges(gamma,file,digest,dir);
  assert.equal(raw.status,"analyzed",raw.error);
  const report=checkedInputRanges(JSON.parse(JSON.stringify(raw)),digest);
  assert.ok(report);
  for (const {proof} of report.declarations) {
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.ok(script.includes(digest));
    const answers=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split("\n");
    assert.deepEqual(answers,["sat","unsat","unsat"]);
    assert.deepEqual(answers,proof.expected);
  }
  return {report,digest,file,bindings};
}

test("an ignored caller's optional predicate can trap. Launch and timers supply no premises",async t=>{
  for (const upper of [7,6]) {
    const {file,digest,report,bindings:{readingsMachine:m}}=await inspect(t,
      upper===7 ? bounded : bounded.replace("self <= 7","self < 7"));
    assert.equal(await launchIntervals(gamma,file,digest),undefined);
    assert.deepEqual(report.totals,{channels:3,callers:2,numericChannels:1,fields:1,
      launch:0,callerFields:1,conditional:1,refined:1,proved:1,open:0});
    const [row]=report.rows;
    assert.equal(row.field,"event.Reading.new_value.#Some");
    assert.equal(row.wire,"event.Reading.newValue.#Some");
    const lines=inputRangeLines(report,digest);
    assert.ok(lines[1].includes("only when that payload is present"));
    assert.equal(lines[2],"  event.Reading.new_value.#Some accepts exactly the integers -2 through -1 or 1 through 2 or 4 through "+upper+".");
    assert.deepEqual(inputRangeLines(report,"wrong"),[]);
    assert.equal(row.type,"Level");
    assert.equal(row.assertion,"ReadingLevel");
    assert.deepEqual(row.intervals,[[-2,-1],[1,2],[4,upper]]);
    assert.equal(row.example.event.payload.newValue.tag,"Some");
    assert.equal(row.example.event.payload.label,"unusual label");
    assert.equal(row.probes.find(x=>x.value===3).error,"ArithmeticError");
    const validate=newValue=>m.protocol.event({kind:"Reading",payload:{label:"unusual label",newValue}});
    validate({tag:"None"});
    for (let value=-4;value<=9;value++) {
      const call=()=>validate({tag:"Some",value});
      if (value===3) assert.throws(call,ArithmeticError);
      else if (value===0 || value< -2 || value>upper) assert.throws(call,RefinementError);
      else call();
    }
  }
});

test("the same numeric declaration has separate launch, init, scalar and record event occurrences",async t=>{
  const source=`module Store
version 1
type Quantity = Nat where self >= 5 && self <= 999
type Pack { amount: Quantity }
event { Add(Quantity) Adjust { by: Pack } }
states v1 { Ready terminal Done }
machine Store(first: Quantity) {
  init(initial_pack: Pack) => enter Ready
  state Ready {
    on Add(n) => enter Done
    on Adjust(a) => enter Done
  }
}`;
  const {report,bindings:{storeMachine:m}}=await inspect(t,source);
  assert.equal(report.declarations.length,1);
  assert.equal(report.totals.proved,4);
  assert.deepEqual(report.rows.map(x=>x.field),["start.first","init.initial_pack.amount","event.Add","event.Adjust.by.amount"]);
  for (const row of report.rows) assert.deepEqual(row.intervals,[[5,999]]);
  for (const amount of [4,5,999,1000]) {
    for (const call of [
      ()=>m.protocol.arguments({first:amount,initialPack:{amount:5}}),
      ()=>m.protocol.arguments({first:5,initialPack:{amount}}),
      ()=>m.protocol.event({kind:"Add",payload:amount}),
      ()=>m.protocol.event({kind:"Adjust",payload:{by:{amount}}})
    ]) if (amount===4 || amount===1000) assert.throws(call,RefinementError); else call();
  }
});

test("Instant and Duration retain their own primitive domains. Alarms and replies are outside this count",async t=>{
  const source=range("time: Instant, wait: Duration, n: Nat, change: Int")
    .replace("state Ready {","state Ready after 10s => Alarm {\n    on Alarm => enter Done");
  const {report,bindings:{readingsMachine:m}}=await inspect(t,source);
  assert.equal(report.totals.fields,4);
  assert.deepEqual(report.callers,["Reading","Stop"]);
  for (const row of report.rows) {
    const min=["Instant","Int"].includes(row.base)?Number.MIN_SAFE_INTEGER:0;
    assert.deepEqual(row.intervals,[[min,Number.MAX_SAFE_INTEGER]]);
  }
  const payload={time:-1,wait:0,n:0,change:-1};
  m.protocol.event({kind:"Reading",payload});
  assert.throws(()=>m.protocol.event({kind:"Reading",payload:{...payload,wait:-1}}),ProtocolError);
  assert.throws(()=>m.protocol.event({kind:"Reading",payload:{...payload,time:0.5}}),ProtocolError);
});

test("each selected named, optional and result payload gets its own complete validator run",async t=>{
  const source=range("sample: Choice, measured: Result<Weight, Int>",`
type Weight = Nat where self >= 2 && self < 8
type Choice = Exact(Weight) | Declined | Partial(Option<Int>)`);
  const {report}=await inspect(t,source);
  assert.equal(report.totals.conditional,4);
  assert.equal(report.totals.proved,4);
  const [exact,partial,ok,err]=report.rows;
  assert.deepEqual(exact.example.event.payload.sample,{tag:"Exact",value:2});
  assert.deepEqual(partial.example.event.payload.sample,
    {tag:"Partial",value:{tag:"Some",value:Number.MIN_SAFE_INTEGER}});
  assert.deepEqual(ok.example.event.payload.measured,{tag:"Ok",value:2});
  assert.deepEqual(err.example.event.payload.measured,{tag:"Err",value:Number.MIN_SAFE_INTEGER});
  for (const r of [exact,ok]) assert.deepEqual(r.intervals,[[2,7]]);
  for (const r of [partial,err]) assert.deepEqual(r.intervals,[[Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER]]);
});

test("a skipped occurrence cannot borrow a declaration from a sibling. A foreign type fails the check",async t=>{
  const source=range("first: Mark, second: Mark","type Mark = Nat where self <= 12");
  for (const mutation of ['plan.checks[0].paths.pop();','plan.checks[0].base="Int";']) {
    const {dir,mutate}=host(t,source);
    mutate("compiler/bin/model/input-range-checks.mjs","return plan;",mutation+" return plan;");
    const file=join(dir,"app.gamma"),{digest}=await compile(gamma,file);
    const probe=await import(pathToFileURL(join(dir,"compiler/bin/model/input-ranges.mjs")));
    const r=await probe.inputRanges(gamma,file,digest);
    if (mutation.includes("pop")) {
      assert.ok(checkedInputRanges(r,digest));
      assert.equal(r.totals.fields,2);
      assert.deepEqual(r.rows.map(x=>x.status),["proved","open"]);
      assert.match(r.rows[1].reason,/No exact scalar projection/);
    } else {
      assert.equal(r.status,"disagreement");
      assert.equal(checkedInputRanges(r,digest),undefined);
    }
  }
});

test("inventory retains dependent, conditional, collection and unprojected fields as open",async t=>{
  const source=range("ok: Nat, coupled: Ordered, extra: List<Int>, deep: A, impossible: Option<Empty>",`
type Pair { low: Int, high: Int }
type Ordered = Pair where self.low <= self.high
type A { next: B }
type B { next: C }
type C { next: D }
type D { count: Nat }
type Empty = Int where self < 1 && self > 1`);
  const {report}=await inspect(t,source);
  assert.equal(report.totals.fields,6);
  assert.equal(report.totals.open,5);
  assert.equal(report.totals.proved,1);
  const [ok,a,b,list,deep,empty]=report.rows;
  assert.equal(ok.status,"proved");
  for (const row of [a,b]) assert.match(row.reason,/Refined parent/);
  assert.match(list.reason,/Collection/);
  assert.match(deep.reason,/No exact scalar projection/);
  assert.match(empty.reason,/No admitted integer/);
  assert.equal(empty.conditional,true);
  assert.ok(report.rows.slice(1).every(row=>!row.intervals && !row.proof));
});

test("inherited record checks can narrow the same scalar differently at two coordinates",async t=>{
  const source=range("order: Option<Offer>, ordinary: Mark",`
type Mark = Int where self >= -3 && self <= 9
type Card { seat_no: Mark, fee: Mark, code: String, visible: Bool }
type Ticket = Card where self.seat_no >= 2 && self.fee < 4 && !self.visible
type Discount = Ticket where self.seat_no != 5 && self.fee >= 1 && self.code == "branch-83"
type Offer = Discount`).replace("machine Readings {","machine Readings(first: Offer) {");
  const {file,digest,report,bindings:{readingsMachine:m}}=await inspect(t,source);
  assert.equal(await launchIntervals(gamma,file,digest),undefined);
  assert.equal(report.totals.proved,5);
  assert.equal(report.declarations.length,3);
  const [a,b,c,d,plain]=report.rows;
  assert.deepEqual(plain.intervals,[[-3,9]]);
  assert.deepEqual(c.parent,{type:"Discount",key:"seatNo"});
  assert.deepEqual(c.intervals,[[2,4],[6,9]]);
  assert.deepEqual(d.intervals,[[1,3]]);
  assert.equal(c.proof,a.proof);
  assert.equal(d.proof,b.proof);
  assert.notEqual(c.proof,d.proof);
  assert.equal(c.example.event.payload.order.value.code,"branch-83");
  for (let seatNo=-4;seatNo<=10;seatNo++) for (let fee=-4;fee<=10;fee++) {
    const card={seatNo,fee,code:"branch-83",visible:false};
    const ok=seatNo>=2 && seatNo<=9 && seatNo!==5 && fee>=1 && fee<=3;
    const event={kind:"Reading",payload:{order:{tag:"Some",value:card},ordinary:0}};
    for (const call of [()=>m.protocol.event(event),()=>m.protocol.arguments({first:card})])
      if (ok) call(); else assert.throws(call,RefinementError);
  }
  const changed=structuredClone(report);
  changed.rows[2].parent.key="fee";
  assert.equal(checkedInputRanges(changed,digest),undefined);
});

test("a parent helper can trap even though its member admits the integer",async t=>{
  const source=range("data: Checked",`
fn defined(n: Int) -> Bool { let unused = 1 / (n - 3) true }
type Reading { count: Int, key: Nat }
type Checked = Reading where self.count >= -2 && self.count <= 7 && defined(self.count) && self.key == 82431`);
  const {report,bindings:{readingsMachine:m}}=await inspect(t,source);
  const [count,key]=report.rows;
  assert.deepEqual(count.intervals,[[-2,2],[4,7]]);
  assert.deepEqual(key.intervals,[[82431,82431]]);
  assert.equal(count.probes.find(p=>p.value===3).error,"ArithmeticError");
  const validate=count=>m.protocol.event({kind:"Reading",payload:{data:{count,key:82431}}});
  assert.throws(()=>validate(3),ArithmeticError);
  for (const n of [-2,2,4,7]) validate(n);
});

test("a single forbidden pair in the interior keeps both fields open, leaving a third independent",async t=>{
  const source=range("data: Checked",`
type Index = Nat where self <= 30
type Triple { first: Index, second: Index, third: Index }
type Checked = Triple where (self.first != 13 || self.second != 17) && self.third >= 29`);
  const {report,bindings:{readingsMachine:m}}=await inspect(t,source);
  const [a,b,c]=report.rows;
  for (const x of [a,b]) {
    assert.match(x.reason,/Refined parent Checked/);
    assert.ok(!x.proof && !x.intervals);
  }
  assert.deepEqual(c.intervals,[[29,30]]);
  for (let first=0;first<=30;first++) for (let second=0;second<=30;second++) for (const third of [28,29,30]) {
    const call=()=>m.protocol.event({kind:"Reading",payload:{data:{first,second,third}}});
    if (third===28 || first===13 && second===17) assert.throws(call,RefinementError); else call();
  }
});

test("a correlated record can be a valid sibling without lending its fields a range",async t=>{
  const source=range("count: Nat, left: Split, right: Fixed",`
type Pair { a: Nat, b: Nat }
type Split = Pair where self.a + self.b == 777
type Fixed = Pair where self.a == 119 && self.b == 883`);
  const {report}=await inspect(t,source);
  const [count,a,b,x,y]=report.rows;
  assert.deepEqual(count.intervals,[[0,Number.MAX_SAFE_INTEGER]]);
  for (const field of [a,b]) assert.match(field.reason,/Refined parent Split/);
  assert.deepEqual(x.intervals,[[119,119]]);
  assert.deepEqual(y.intervals,[[883,883]]);
  for (const row of [count,x,y]) {
    const {left,right}=row.example.event.payload;
    assert.equal(left.a+left.b,777);
    assert.deepEqual(right,{a:119,b:883});
  }
});

test("all 16 binary relations earn two independent ranges exactly for nonempty rectangles",async t=>{
  const cells=[[0,0],[0,1],[1,0],[1,1]];
  for (let mask=0;mask<16;mask++) {
    const allowed=cells.filter((_,i)=>mask & (1<<i));
    const rule=allowed.map(([a,b])=>`(self.a == ${a} && self.b == ${b})`).join(" || ") || "false";
    const source=range("data: Checked",`
type Bit = Nat where self <= 1
type Pair { a: Bit, b: Bit }
type Checked = Pair where ${rule}`);
    const {report,bindings:{readingsMachine:m}}=await inspect(t,source);
    for (const [a,b] of cells) {
      const call=()=>m.protocol.event({kind:"Reading",payload:{data:{a,b}}});
      if (allowed.some(([x,y])=>x===a && y===b)) call(); else assert.throws(call,RefinementError);
    }
    const axes=[0,1].map(i=>[...new Set(allowed.map(pair=>pair[i]))]);
    const rectangle=allowed.length>0 && allowed.length===axes[0].length*axes[1].length;
    assert.equal(report.rows.length,2);
    for (const [i,row] of report.rows.entries()) {
      if (rectangle) assert.deepEqual(row.intervals,[[axes[i][0],axes[i].at(-1)]],rule);
      else assert.match(row.reason,/Refined parent/);
    }
  }
});

test("an empty, untranslated or missing parent cannot fall back to a scalar proof",async t=>{
  const input=rule=>range("data: Checked",`
type Pair { first: Nat, second: Nat }
type Checked = Pair where ${rule}`);
  for (const rule of ["self.first < 0", 'self.first > 2 && "a" + "b" == "ab"']) {
    const {report}=await inspect(t,input(rule));
    assert.equal(report.totals.open,2);
    assert.ok(report.rows.every(r=>!r.proof && !r.intervals));
  }
  for (const change of ["plan.records.pop();","plan.records[0].variables.pop();","host"]) {
    const {dir,mutate}=host(t,input("self.first > 2"));
    if (change==="host") mutate("runtime/src/protocol.ts","let variants = layout.events;",
      "if (event.payload?.data?.first === 2) return; let variants = layout.events;");
    else mutate("compiler/bin/model/input-range-checks.mjs","return plan;",change+" return plan;");
    const file=join(dir,"app.gamma"),{digest}=await compile(gamma,file);
    const probe=await import(pathToFileURL(join(dir,"compiler/bin/model/input-ranges.mjs")));
    const r=await probe.inputRanges(gamma,file,digest);
    if (change==="plan.records.pop();") assert.equal(checkedInputRanges(r,digest).totals.open,2);
    else assert.equal(r.status,"disagreement",r.error);
  }
});

test("no impossible sibling or omitted predicate can grant an exact full-input range",async t=>{
  for (const source of [
    range("score: Nat, label: Blank",'type Blank = String where self != "" && self == ""'),
    range("score: Unchecked",'type Unchecked = Int where self >= 0 && "a" + "b" == "ab"')
  ]) {
    const {report}=await inspect(t,source);
    assert.equal(report.totals.open,1);
    assert.equal(report.totals.proved,0);
    assert.equal(report.rows[0].intervals,undefined);
    assert.ok(report.rows[0].reason);
  }
});

test("a changed program, proof, path, example or count cannot borrow the result",async t=>{
  const {file,digest,report}=await inspect(t,bounded);
  assert.equal(checkedInputRanges(report,"different"),undefined);
  assert.equal((await inputRanges(gamma,file,"different")).status,"unverified");
  for (const change of [
    r=>r.rows.pop(),r=>r.callers.pop(),r=>r.totals.open++,r=>r.declarations[0].proof.expected.pop(),
    r=>r.rows[0].proof="other",r=>r.rows[0].conditional=false,r=>r.rows[0].field="start.fake",
    r=>r.rows[0].example.event.payload.newValue={tag:"None"},r=>r.rows[0].intervals[0][1]++,
    r=>r.rows[0].probes.pop(),r=>delete r.evidence
  ]) {
    const r=structuredClone(report);
    change(r);
    assert.equal(checkedInputRanges(r,digest),undefined,String(change));
  }
});

test("a host accepting a forbidden payload or refusing an endpoint contradicts the proof",async t=>{
  for (const mutation of [
    'if (event.payload?.newValue?.value === 8) return;',
    'if (event.payload?.newValue?.value === 7) fail(event.kind, "too high");'
  ]) {
    const {dir,mutate}=host(t,bounded);
    mutate("runtime/src/protocol.ts","let variants = layout.events;",mutation+" let variants = layout.events;");
    const file=join(dir,"app.gamma"),{digest}=await compile(gamma,file);
    const probe=await import(pathToFileURL(join(dir,"compiler/bin/model/input-ranges.mjs")));
    const r=await probe.inputRanges(gamma,file,digest);
    assert.equal(r.status,"disagreement",r.error);
    assert.match(r.error,/event.Reading.new_value.#Some = [78]/);
    assert.equal(checkedInputRanges(r,digest),undefined);
  }
});

test("a full review reports exact caller bounds and the validation gaps independently of dispatch",t=>{
  const {file,dir}=fixture(t,readFileSync(join(import.meta.dirname,"../auto-holdout/museum/loan.gamma"),"utf8"));
  const out=join(dir,"out");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8"});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const r=checkedInputRanges(e.inputRanges,e.currentInduction.digest);
  assert.ok(r.totals.callerFields>0);
  assert.match(text,/event.Reading.humidity accepts exactly the integers 0 through 100/);
  assert.match(text,/Other inputs must be valid/);
  const copy=structuredClone(r);
  copy.rows.pop();
  assert.deepEqual(inputRangeLines(copy,e.currentInduction.digest),[]);
});

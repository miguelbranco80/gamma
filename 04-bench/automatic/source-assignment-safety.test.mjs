// Compare assignments themselves against valid source, including inputs
// that cannot reach the end of an eager constructor. Drive the original
// generated machine in SQLite before deliberately editing a projection.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {gamma} from "./choice-cases.mjs";
import {checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {ArithmeticError,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";

async function fixture(t,body,{decl="",out="(Option<Int>)",type="Int",events=false}={}) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-assignment-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"case.gamma");
  writeFileSync(file,`module Assign
version 1
${decl}
states v1 { terminal Done${out} }
machine Assign(v: ${type}) {
  init() => { ${body} }
}
`);
  const cmd=events?"__event-plan":"__induction-plan";
  const p=JSON.parse(execFileSync(gamma,[cmd,file],{encoding:"utf8"}));
  const {machine}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  t.after(()=>store.close());
  let n=0;
  function launch(v) {
    const id=String(n++);
    try {store.createInstance(machine,id,{v});}
    catch (err) {
      assert.equal(store.db.prepare("SELECT count(*) AS n FROM envelopes WHERE id=?").get(id).n,0);
      throw err;
    }
    return store.getState(id).state.value;
  }
  return {p,launch,updates:p.handlers[0].routes[0].updates};
}

function counts(p,checked,inactive) {
  const r=compare(p);
  assert.deepEqual([r.checked,r.inactive,r.open],[checked,inactive,0]);
}

test("eager payloads must finish before any constructor tag or record member is active",async t=>{
  for (const [body,out,n] of [
    ["enter Done(Some(1/(v-v)))","(Option<Int>)",2],
    ["enter Done(Some(Some(1/(v-v))))","(Option<Option<Int>>)",3],
    ["enter Done { flag: true, n: 1/(v-v) }"," { flag: Bool, n: Int }",2],
    ["enter Done((Pair { flag: true, n: 1/(v-v) }) with { n: 4 })","(Pair)",2],
  ]) {
    const {p,launch}=await fixture(t,body,{out,decl:"type Pair { flag: Bool, n: Int }"});
    assert.throws(()=>launch(4),ArithmeticError);
    counts(p,0,n);
  }
});

test("a change only on the trapping branch cannot disprove a reachable None",async t=>{
  const {p,launch,updates}=await fixture(t,"enter Done(if v == 0 { None } else { Some(1/(v-v)) })");
  assert.deepEqual(launch(0),{tag:"None"});
  assert.throws(()=>launch(1),ArithmeticError);
  counts(p,1,1);
  updates["saved.#isSome"]="false";
  counts(p,1,1);
  updates["saved.#isSome"]="true";
  assert.throws(()=>compare(p),CoverageError);
});

test("short circuits control arithmetic inside the active constructor",async t=>{
  for (const [op,left,expected] of [["||","v == 0",true],["&&","v != 0",false]]) {
    const {p,launch,updates}=await fixture(t,"enter Done(Some("+left+" "+op+" 1/(v-v) == 0))",
      {out:"(Option<Bool>)"});
    assert.deepEqual(launch(0),{tag:"Some",value:expected});
    assert.throws(()=>launch(3),ArithmeticError);
    counts(p,2,0);
    updates["saved.#Some"]=String(expected);
    counts(p,2,0);
    updates["saved.#Some"]=String(!expected);
    assert.throws(()=>compare(p),CoverageError);
  }
});

test("constructor arguments use declared types and the caller's lexical scope",async t=>{
  const decl="type Maybe = Option<Int>\n"+
    "fn read(v: Int, x: Maybe) -> Int { match x { Some(k) => k + v None => v } }";
  const {p,launch,updates}=await fixture(t,"enter Done(read(v+1, Some(v)))",{out:"(Int)",decl});
  assert.equal(launch(4),9);
  counts(p,1,0);
  updates.saved="(+ 2 (* 2 "+p.handlers[0].vars["start.v"]+"))";
  assert.throws(()=>compare(p),CoverageError);
  const bad=await fixture(t,"enter Done(read(v,Some(1/(v-v))))",{out:"(Int)",decl});
  assert.throws(()=>bad.launch(4),ArithmeticError);
  counts(bad.p,0,1);
});

test("inactive Result payloads cannot make the selected arm fail",async t=>{
  const decl="fn read(n: Result<Int,Int>) -> Int { match n { Ok(k) => k Err(e) => -e } }";
  const {p,launch}=await fixture(t,"enter Done(read(if v == 0 { Ok(7) } else { Err(4 / v) }))",
    {out:"(Int)",decl});
  assert.equal(launch(0),7);
  assert.equal(launch(2),-2);
  counts(p,1,0);
});

test("a text payload retains operand order through an optional constructor",async t=>{
  const {p,launch}=await fixture(t,'enter Done(Some(("A" + v) + "B"))',
    {type:"String",out:"(Option<String>)",events:true});
  assert.deepEqual(launch("xyz"),{tag:"Some",value:"AxyzB"});
  counts(p,2,0);
  const output=p.handlers[0].routes[0].updates["saved.#Some"];
  const used=p.joins.find(([name])=>name===output);
  [used[1],used[2]]=[used[2],used[1]];
  assert.throws(()=>compare(p),CoverageError);
});

test("a destination predicate can reject every returned number",async t=>{
  const {p,launch}=await fixture(t,"enter Done(v-v)",{out:"(Positive)",decl:"type Positive = Int where self > 0"});
  assert.throws(()=>launch(3),RefinementError);
  counts(p,0,1);
});

test("eager statements must finish before a separate field gets credit",async t=>{
  const {p,launch}=await fixture(t,"let unused = 4 / (v - v)\n enter Done(7)",{out:"(Int)"});
  assert.throws(()=>launch(3),ArithmeticError);
  counts(p,0,1);
});

test("a failing outgoing argument prevents both the command and the following save",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-lift-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"lift.gamma");
  writeFileSync(file,`module Lift
version 1
external Hoist {
  send take(floor: Int, timeout: Duration) -> Arrived | TimedOut | UncertainCrash
}
states v1 { Waiting(Int) terminal Done }
machine Lift(n: Int) uses Hoist {
  init() => {
    send Hoist.take(1 / (n - n), timeout: 1s)
    enter Waiting(7)
  }
  state Waiting {
    on Hoist.take::{Arrived | TimedOut | UncertainCrash} => enter Done
  }
}
`);
  const {machine}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"lift",nowMs:()=>0});
  t.after(()=>store.close());
  assert.throws(()=>store.createInstance(machine,"job",{n:7}),ArithmeticError);
  for (const table of ["envelopes","outbox"])
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM "+table).get().n,0);
  counts(JSON.parse(execFileSync(gamma,["__induction-plan",file])),0,3);
});

test("an unused optional alias still evaluates its payload",async t=>{
  const {p,launch}=await fixture(t,"let bad = Some(1/(v-v)) enter Done(7)",{out:"(Int)"});
  assert.throws(()=>launch(2),ArithmeticError);
  counts(p,0,1);
});

test("a constructor alias preserves its own lexical binding and all live inner slots",async t=>{
  const {p,launch,updates}=await fixture(t,
    "let x = v + 1 let x = if v == 0 { None } else { Some(Some(x)) } enter Done(x)",
    {out:"(Option<Option<Int>>)"});
  assert.deepEqual(launch(0),{tag:"None"});
  assert.deepEqual(launch(4),{tag:"Some",value:{tag:"Some",value:5}});
  counts(p,3,0);
  updates["saved.#Some.#Some"]=p.handlers[0].vars["start.v"];
  assert.throws(()=>compare(p),CoverageError);
});

test("a Result alias fills only the inactive arm and preserves failures in the other one",async t=>{
  const {p,launch,updates}=await fixture(t,
    "let x = if v == 0 { Ok(1) } else { Err(1/(v-v)) } enter Done(x)",
    {out:"(Result<Int,Int>)"});
  assert.deepEqual(launch(0),{tag:"Ok",value:1});
  assert.throws(()=>launch(2),ArithmeticError);
  counts(p,2,1);
  updates["saved.#Err"]="88";
  counts(p,2,1);
  updates["saved.#Ok"]="88";
  assert.throws(()=>compare(p),CoverageError);
});

test("a literal None alias acquires no active payload or refinement",async t=>{
  const {p,launch}=await fixture(t,"let n = None enter Done(n)",{
    decl:"type Positive = Int where self > 0\ntype Maybe = Option<Positive>",out:"(Maybe)"});
  assert.deepEqual(launch(0),{tag:"None"});
  counts(p,1,1);
});

test("impossible text joins cannot provide an example for a later assignment",async t=>{
  for (const expr of [
    '(v + "a") == (v + "b")',
    '("a" + v) == ("b" + v)',
    '("" + v) != v',
    '(v + "!") == v',
    '("α" + "🌕") != "α🌕"',
  ]) {
    const {p,launch}=await fixture(t,"let must = if "+expr+" { 7 } else { 1/0 } enter Done(42)",
      {type:"String",out:"(Int)",events:true});
    assert.throws(()=>launch(""),ArithmeticError);
    assert.throws(()=>launch("π"),ArithmeticError);
    counts(p,0,1);
  }
});

test("a possible append still exposes an incorrect projected value",async t=>{
  const {p,launch,updates}=await fixture(t,
    'let must = if (v + "🌕") == "α🌕" { 7 } else { 1/0 } enter Done(42)',
    {type:"String",out:"(Int)",events:true});
  assert.equal(launch("α"),42);
  assert.throws(()=>launch("π"),ArithmeticError);
  counts(p,1,0);
  updates.saved="0";
  assert.throws(()=>compare(p),CoverageError);
});

const windows=`type Span { low: Int, high: Int }
type Ordered = Span where self.low <= self.high
type Window = Ordered where self.high - self.low <= 5`;

test("both record restrictions count even when a narrow test is the only way to finish",async t=>{
  for (const [condition,v] of [
    ["v.low > v.high",{low:6,high:5}],
    ["v.high - v.low > 5",{low:0,high:6}],
  ]) {
    const {p,launch}=await fixture(t,"let n = if "+condition+" { 0 } else { 1/0 } enter Done(n)",
      {decl:windows,out:"(Int)",type:"Window"});
    assert.throws(()=>launch(v),RefinementError);
    assert.throws(()=>launch({low:0,high:5}),ArithmeticError);
    counts(p,0,1);
  }
});

test("the record belongs to the chosen option payload only",async t=>{
  const decl=windows+"\nfn size(v: Option<Window>) -> Int { match v { Some(b) => b.high-b.low None => -1 } }";
  const {p,launch,updates}=await fixture(t,"enter Done(size(v))",{decl,out:"(Int)",type:"Option<Window>"});
  assert.equal(launch({tag:"None"}),-1);
  assert.equal(launch({tag:"Some",value:{low:1,high:6}}),5);
  assert.throws(()=>launch({tag:"Some",value:{low:1,high:7}}),RefinementError);
  counts(p,1,0);
  updates.saved="0";
  assert.throws(()=>compare(p),CoverageError);
});

test("a missing option never has to inhabit its empty record type",async t=>{
  const decl=windows+"\ntype Impossible = Window where self.low > self.high";
  const {p,launch}=await fixture(t,"enter Done(v)",{decl,out:"(Option<Impossible>)",type:"Option<Impossible>"});
  assert.deepEqual(launch({tag:"None"}),{tag:"None"});
  assert.throws(()=>launch({tag:"Some",value:{low:1,high:1}}),RefinementError);
  counts(p,1,2);
});

test("the mix desk must keep the incoming revision when it wins",()=>{
  const file=join(import.meta.dirname,"../exp13-radio/original.gamma");
  const p=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:8<<20}));
  counts(p,67,0);
  for (const seat of ["Opener","Feature","Closer"]) {
    const q=structuredClone(p);
    const h=q.handlers.find(h=>h.event==="Set"+seat);
    const field="saved."+seat.toLowerCase()+".revision";
    assert.ok(h.vars[field]);
    h.routes[0].updates[field]=h.vars[field];
    assert.throws(()=>compare(q),new RegExp("Set"+seat+".*"+field));
  }
});

test("division inside a whole-record rule uses checked truncation and short circuiting",async t=>{
  for (const allowZero of [false,true]) {
    const decl="type Ratio { num: Int, den: Int }\ntype Rule = Ratio where "+
      (allowZero?"self.den == 0 || ":"")+"self.num / self.den == -2";
    const {p,launch}=await fixture(t,"enter Done(v)",{type:"Ratio",out:"(Rule)",decl});
    assert.deepEqual(launch({num:-5,den:2}),{num:-5,den:2});
    assert.throws(()=>launch({num:-5,den:1}),RefinementError);
    if (allowZero) assert.deepEqual(launch({num:3,den:0}),{num:3,den:0});
    else assert.throws(()=>launch({num:3,den:0}),ArithmeticError);
    counts(p,2,0);
    const h=p.handlers[0],r=h.routes[0];
    r.updates["saved.num"]="(ite (= "+h.vars["start.v.den"]+" 0) (+ "+
      h.vars["start.v.num"]+" 1) "+h.vars["start.v.num"]+")";
    if (allowZero) assert.throws(()=>compare(p),/saved\.num/);
    else counts(p,2,0);
  }
});

test("an overflowing record predicate cannot witness a successful assignment",async t=>{
  const {p,launch}=await fixture(t,"enter Done(v)",{
    type:"Span",out:"(Window)",decl:windows,
  });
  const limit=Number.MAX_SAFE_INTEGER;
  assert.throws(()=>launch({low:-limit,high:limit}),ArithmeticError);
  assert.deepEqual(launch({low:limit-5,high:limit}),{low:limit-5,high:limit});
  counts(p,2,0);
});

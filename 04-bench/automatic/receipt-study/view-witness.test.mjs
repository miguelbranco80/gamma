// An equal clock, a forgotten assignment and a reversed concatenation
// each give a plausible false equality. Challenge each with SQLite.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import test from "node:test";
import {createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {receiptEquation} from "../../../compiler/bin/model/receipt-equation.mjs";
import {checkedViewFields,receiptViewFormula,viewFindings} from "../../../compiler/bin/model/receipt-view-proof.mjs";
import {confirmViews} from "../../../compiler/bin/model/receipt-views.mjs";
import {RequestMismatch} from "../../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma} from "../choice-cases.mjs";

const source=`module Chits
version 1
type Words { a: String, b: String }
type Entry { words: Words, flag: Bool, stamp: Instant }
type Panel { title: String, flag: Bool, stamp: Instant }
external Gate {
  send issue(timeout: Duration) -> Done(Words) | TimedOut | UncertainCrash
  send readonly check(timeout: Duration) -> Seen(Words) | TimedOut
}
states v1 { Sending(Bool) Looking(Bool) terminal Final(Entry) terminal Failed }
machine Chits(flag: Bool) uses Gate {
  init() => { send Gate.issue(timeout: 1s) enter Sending(flag) }
  state Sending(f) {
    on Gate.issue::Done(r) => enter Final(Entry { words: r, flag: f, stamp: now })
    on Gate.issue::{TimedOut | UncertainCrash} => { send Gate.check(timeout: 1s) enter Looking(!f) }
  }
  state Looking(f) {
    on Gate.check::Seen(r) => enter Final(Entry { words: Words { a: r.b, b: r.a }, flag: f, stamp: now })
    on Gate.check::TimedOut => enter Failed
  }
}
view v1 -> Panel {
  Sending | Looking | Failed => Panel { title: "AB", flag: false, stamp: 0 }
  Final(e) => Panel { title: e.words.a + e.words.b, flag: e.flag, stamp: e.stamp }
}`;

async function answer(b,words,loss) {
  let now=47;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    const runner=createRunner(b.chitsMachine,store,{execEmit:assert.fail,async execSend(c) {
      if (c.kind==="Gate.issue") {
        if (loss) {now+=1000;return {tag:"TimedOut"};}
        return {tag:"Done",value:words};
      }
      assert.equal(c.kind,"Gate.check");
      return {tag:"Seen",value:words};
    }});
    runner.create("row",{flag:true});
    await runner.pumpUntilQuiescent("row",3);
    const {title,flag,stamp}=b.chitsViews.v1(runner.getState("row").state);
    return [title,flag,stamp];
  } finally {store.close();}
}

test("reading the wrong clock, saved flag or word order contradicts a committed display",async t=>{
  const {file}=fixture(t,source);
  const {bindings}=await compile(gamma,file);
  const pairs=[];
  for (const words of [{a:"AB",b:""},{a:"A",b:"B"}])
    pairs.push({direct:await answer(bindings,words,false),lookup:await answer(bindings,words,true)});
  assert.deepEqual(pairs,[
    {direct:["AB",true,47],lookup:["AB",false,1047]},
    {direct:["AB",true,47],lookup:["BA",false,1047]}
  ]);
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const q={from:"Sending",direct:"Gate.issue::Done",loss:"Gate.issue::TimedOut",checking:"Looking",recovered:"Gate.check::Seen"};
  const fields=checkedViewFields(plan,p);
  const {script,anchors}=receiptViewFormula(p,plan,q,fields,pairs);
  function check(input) {
    const results=execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
    return viewFindings(fields,anchors,results);
  }
  const good=check(script);
  confirmViews(good,pairs);
  assert.deepEqual(good.outcomes.map(r=>r.relation),["open","different","open"]);
  assert.deepEqual(good.implications,[{path:"v1.title",value:"AB",directToLookup:false,lookupToDirect:false}]);
  const {a,b,c,header}=receiptEquation(p,plan,q);
  const x=c.vars["input.a"],y=c.vars["input.b"];
  const edits=[
    script.replace("(joinText "+y+" "+x+")","(joinText "+x+" "+y+")"),
    script.replaceAll("(= "+c.vars.saved+" "+b.routes[0].updates.saved+")","(= "+c.vars.saved+" "+b.vars.saved+")"),
    script.replace(header,header+"\n(assert (= "+a.vars.now+" "+c.vars.now+"))\n")
  ];
  for (const [i,input] of edits.entries()) {
    const bad=check(input);
    assert.equal(bad.outcomes[i].relation,"equal",fields[i].path);
    if (i===0) {
      assert.equal(bad.implications[0].directToLookup,true);
      assert.throws(()=>confirmViews({...good,implications:bad.implications},pairs),RequestMismatch);
    }
    assert.throws(()=>confirmViews(bad,pairs),RequestMismatch);
  }
});

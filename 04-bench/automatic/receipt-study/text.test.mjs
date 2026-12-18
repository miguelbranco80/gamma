import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import test from "node:test";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {checkedViewFields,receiptViewFormula,viewFindings} from "../../../compiler/bin/model/receipt-view-proof.mjs";
import {regroup} from "../../../compiler/bin/model/text-equations.mjs";
import {fixture,gamma} from "../choice-cases.mjs";

const q={from:"Sending",direct:"Gate.issue::Done",loss:"Gate.issue::TimedOut",
  checking:"Looking",recovered:"Gate.check::Seen"};
function source(a,b) {
  return `module Signs
version 1
type Notice { x: String, y: String }
external Gate {
  send issue(code: String, timeout: Duration) -> Done(Notice) | TimedOut | UncertainCrash
  send readonly check(code: String, timeout: Duration) -> Seen(Notice) | TimedOut
}
states v1 { Sending Looking terminal Direct(Notice) terminal Recovered(Notice) terminal Absent }
machine Signs(code: String) uses Gate {
  init() => { send Gate.issue(code, timeout: 1s) enter Sending }
  state Sending {
    on Gate.issue::Done(r) => enter Direct(r)
    on Gate.issue::{TimedOut | UncertainCrash} => { send Gate.check(code, timeout: 1s) enter Looking }
  }
  state Looking {
    on Gate.check::Seen(r) => enter Recovered(r)
    on Gate.check::TimedOut => enter Absent
  }
}
view v1 -> String {
  Sending | Looking | Absent => "Pending"
  Direct(r) => ${a}
  Recovered(r) => ${b}
}
`;
}

async function inspect(t,a,b) {
  const {file}=fixture(t,source(a,b));
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const fields=checkedViewFields(plan,p);
  const {script}=receiptViewFormula(p,plan,q,fields,[]);
  function test(input) {
    const answers=execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
    return viewFindings(fields,[],answers).all;
  }
  return {result:test(script),without:f=>test(script.split("\n").filter(s=>!f(s)).join("\n"))};
}

test("the order of the pieces matters, the grouping and empty literals do not",async t=>{
  const nested=await inspect(t,'(r.x + r.y) + "_"','r.x + (r.y + "_")');
  assert.equal(nested.result,"equal");
  assert.equal(nested.without(s=>s.match(/joinText/g)?.length>1),"open");
  for (const [a,b] of [['r.x + ""','"" + r.x'],['"" + ""','""'],['r.x + r.y','(r.x + "") + r.y']])
    assert.equal((await inspect(t,a,b)).result,"equal");
  assert.equal((await inspect(t,"r.x + r.y","r.y + r.x")).result,"open");
  // A common first or last part can be cancelled. Two arbitrary
  // partitions of the same public title need not share either part.
  const end=await inspect(t,'r.x + "AB"','r.x + "BA"');
  assert.equal(end.result,"different");
  assert.equal(end.without(s=>s.includes("afterPrefix")),"open");
  assert.equal((await inspect(t,'"AB" + r.x','"BA" + r.x')).result,"different");
  assert.equal((await inspect(t,'r.x + "B"','"A" + r.y')).result,"open");
});

test("a doubling expression cannot force unbounded expansion",()=>{
  const joins=Array.from({length:80},(_,i)=>["x"+(i+1),"x"+i,"x"+i]);
  const extra=regroup({strings:[],joins});
  assert.ok(extra.length>0 && extra.length<=65536);
  assert.ok(extra.split("\n").every(s=>(s.match(/joinText/g)?.length??0)<64));
});

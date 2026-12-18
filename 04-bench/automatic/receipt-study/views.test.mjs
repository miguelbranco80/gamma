import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {checkEquation} from "../../../compiler/bin/model/receipt-equation.mjs";
import {checkedViewFields,proveReceiptViews,viewFindings} from "../../../compiler/bin/model/receipt-view-proof.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {program} from "./all-pairs.mjs";

const q={from:"Sending",direct:"Gate.release::Done",loss:"Gate.release::TimedOut",
  checking:"Looking",recovered:"Gate.check::Seen"};
const first=program(5,10);
const panel=first.replace("external Gate", "type Panel { sign: String, lane: String }\nexternal Gate")
  .replace(/view v1 .*/,`view v1 -> Panel {
  Sending | Looking => Panel { sign: "Pending", lane: "P" }
  Open => Panel { sign: "Admit", lane: "A" }
  Closed => Panel { sign: "Hold", lane: "A" }
}`);

async function inspect(t,text) {
  const {file,dir}=fixture(t,text);
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const fields=checkedViewFields(plan,p);
  const r=proveReceiptViews(p,plan,q,fields,[],dir);
  const answers=execFileSync("z3",[join(dir,r.proof.file)],{encoding:"utf8"});
  assert.deepEqual(answers.trim().split(/\s+/),r.proof.expected);
  return {r,p,plan,fields,dir};
}

test("opposite tags can produce the same board, or disagree in exactly one coordinate",async t=>{
  const {r,p,plan,fields}=await inspect(t,panel);
  assert.equal(r.all,"different");
  assert.deepEqual(r.outcomes.map(x=>[x.path,x.relation]),[["v1.sign","different"],["v1.lane","equal"]]);
  const hidden=await inspect(t,panel.replace('"Admit"','"Hold"'));
  assert.equal(hidden.r.all,"equal");
  assert.equal(checkEquation(hidden.p,hidden.plan,q).status,"open");
  const missing=structuredClone(plan);
  missing.handlers.find(h=>h.event===q.recovered).routes.pop();
  assert.throws(()=>checkedViewFields(missing,p),/changed effects|coverage/);
  const another=structuredClone(plan);
  another.viewProjection.open++;
  assert.throws(()=>checkedViewFields(another,p),/checked decisions/);
  assert.throws(()=>viewFindings(fields,[],r.proof.expected.slice(1)),/Missing public/);
  assert.throws(()=>viewFindings(fields,[],["sat","unsat","unsat",...r.proof.expected.slice(3)]),/Empty comparison/);
});

test("a common clock would make the two answers seem to agree",async t=>{
  const base=program(10,10).replace("machine Locks(code: String)", "machine Locks(code: String, until: Instant)");
  const timed=base.replaceAll(/if .*? \{ enter Open/g,"if now < until { enter Open");
  assert.equal((await inspect(t,base)).r.all,"equal");
  const {r,plan,p,fields}=await inspect(t,timed);
  assert.equal(r.all,"open");
  const anchors=["Open","Closed"].map(v=>({direct:[v],lookup:[v]}));
  const check=proveReceiptViews(p,plan,q,fields,anchors);
  assert.ok(check.implications.every(x=>!x.directToLookup && !x.lookupToDirect));
});

test("reversing one implication admits a counterexample on a two-flag receipt",async t=>{
  const {r,p,plan,fields,dir}=await inspect(t,program(8,14));
  assert.equal(r.all,"open");
  const anchors=["Open","Closed"].map(v=>({direct:[v],lookup:[v]}));
  const check=proveReceiptViews(p,plan,q,fields,anchors,dir,1);
  assert.deepEqual(check.implications,[
    {path:"v1",value:"Open",directToLookup:true,lookupToDirect:false},
    {path:"v1",value:"Closed",directToLookup:false,lookupToDirect:true}
  ]);
  const file=join(dir,check.proof.file);
  const script=readFileSync(file,"utf8");
  // Replace just the last direction (lookup to direct) with its
  // converse. Leave every prefix, route and clock constraint intact.
  const blocks=script.split("(push 1)\n");
  assert.notEqual(blocks.at(-2),blocks.at(-1));
  blocks[blocks.length-1]=blocks.at(-2);
  const altered=blocks.join("(push 1)\n");
  const answers=execFileSync("z3",["-in","-smt2"],{input:altered,encoding:"utf8"}).trim().split(/\s+/);
  assert.deepEqual(answers,[...check.proof.expected.slice(0,-1),"sat"]);
});

import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {checkedViewFields,proveReceiptViews} from "../../../compiler/bin/model/receipt-view-proof.mjs";
import {checkedReceiptViews,confirmViews} from "../../../compiler/bin/model/receipt-views.mjs";
import {receiptViewLines} from "../../../compiler/bin/model/receipt-views-text.mjs";
import {fixture,gamma,rerunProof} from "../choice-cases.mjs";
import {program} from "./all-pairs.mjs";
import {source as census} from "../terminal-amount-cases.mjs";

const q={from:"Sending",direct:"Gate.release::Done",loss:"Gate.release::TimedOut",
  checking:"Looking",recovered:"Gate.check::Seen"};
const none={tag:"None"},zero={tag:"Some",value:0};
const pair=(a,b)=>({direct:[{...a}],lookup:[{...b}]});
function optional(a,b,open="Some(0)",closed="None",type="Nat") {
  return program(a,b).replace(/view v1 .*/,
    `view v1 -> Option<${type}> { Sending | Looking => None Open => ${open} Closed => ${closed} }`);
}
async function inspect(t,source,seen=[],question=q) {
  const {file,dir}=fixture(t,source);
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const fields=checkedViewFields(plan,p);
  const r=proveReceiptViews(p,plan,question,fields,seen,dir);
  rerunProof(r,dir,r.proof.expected);
  confirmViews(r,seen);
  return {r,p,plan,fields};
}

test("opposite answers separate no count and zero, and compare actual payloads",async t=>{
  const {r,p,plan,fields}=await inspect(t,optional(5,10),[pair(none,zero),pair(zero,none)]);
  assert.equal(r.all,"different");
  assert.deepEqual(fields,[{path:"v1",type:"Option",inner:"Int"}]);
  assert.throws(()=>confirmViews(r,[pair(none,none)]),/contradict/);
  const hidden=await inspect(t,optional(5,10,"None"),[pair(none,none)]);
  assert.equal(hidden.r.all,"equal");
  const values=await inspect(t,optional(5,10,"Some(0)","Some(1)"));
  assert.equal(values.r.all,"different");
  for (const leaf of ["#Some","#isSome"]) {
    const changed=structuredClone(plan);
    const route=changed.handlers.find(h=>h.event===q.direct).routes.find(r=>r.to==="Open");
    delete route.views.fields["v1."+leaf];
    assert.throws(()=>proveReceiptViews(p,changed,q,fields,[]),/Missing view assignment/);
  }
});

test("implication compares the actual option including tag and value",async t=>{
  const {r}=await inspect(t,optional(8,14),[pair(none,none),pair(zero,zero),pair(zero,zero),pair(none,zero)]);
  assert.equal(r.all,"open");
  assert.deepEqual(r.implications,[
    {path:"v1",value:none,directToLookup:false,lookupToDirect:true},
    {path:"v1",value:zero,directToLookup:true,lookupToDirect:false}
  ]);
  assert.throws(()=>confirmViews(r,[pair(zero,none)]),/contradict a proved implication/);
  const note=await inspect(t,optional(8,14,'Some("go")',"None","String"),[pair(none,none)]);
  assert.equal(note.r.implications[0].lookupToDirect,true);
  const flag=await inspect(t,optional(8,14,"Some(false)","None","Bool"),[pair(none,none)]);
  assert.equal(flag.r.implications[0].lookupToDirect,true);
  await assert.rejects(inspect(t,optional(5,10,"Some(Some(0))","None","Option<Nat>")),
    /scalar payload/);
});

test("the real one-file comparison carries an optional result through SQLite and the saved report",t=>{
  const {dir}=fixture(t,optional(8,14));
  execFileSync(gamma,["review","only.gamma","--out","report"],{cwd:dir,timeout:180000});
  const out=join(dir,"report"),current=join(out,"current");
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const rows=checkedReceiptViews(e,current);
  assert.ok(rows.length,e.receiptViews?.error);
  assert.ok(rows.every(r=>r.all==="open"));
  const text=receiptViewLines(e,out).join("\n");
  assert.match(text,/Proved · v1 = (Some\(0\) directly|None after lookup) implies the same/);
  assert.doesNotMatch(text,/"tag":/);
  for (const r of rows) rerunProof(r,current,r.proof.expected);
  const a=e.receiptViews.rows.find(r=>r.implications.length).implications[0];
  a.value=a.value.tag==="None"?zero:none;
  assert.deepEqual(checkedReceiptViews(e,current),[]);
});

test("the presence bit can depend on the count, an absent payload has no observable value",async t=>{
  const question={from:"Sending",direct:"Atlas.submit::Accepted",loss:"Atlas.submit::TimedOut",
    checking:"Checking",recovered:"Atlas.find::Found"};
  const source=census.replace(/view v1[^]*/,`view v1 -> Option<Nat> {
  Published(s) => if s.entry.birds == 0 { None } else { Some(s.entry.birds) }
  Open | Waiting | Sending | Checking | Closed | Disputed | Declined | Unconfirmed => None
}`);
  const {r,p,plan,fields}=await inspect(t,source,[pair(none,none)],question);
  assert.equal(r.all,"equal");
  const terms=plan.handlers.find(h=>h.event===question.direct).routes.find(r=>r.to==="Published").views.fields;
  const tag=terms["v1.#isSome"],item=terms["v1.#Some"];
  assert.ok(tag && !["true","false"].includes(tag) && item);
  const compare=()=>proveReceiptViews(p,plan,question,fields,[]).all;
  terms["v1.#Some"]="(ite "+tag+" "+item+" 7)";
  assert.equal(compare(),"equal");
  terms["v1.#Some"]="(ite "+tag+" 7 "+item+")";
  assert.equal(compare(),"open");
  delete terms["v1.#Some"];
  assert.throws(compare,/Missing view assignment/);
});

// A named input read should not obstruct a checked equivalence proof.
import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=readFileSync(resolve(import.meta.dirname,"../litter/cleanup.gamma"),"utf8");
const named=source.replace("let teams = teamCount(people, route.narrow)",
  "let narrow = route.narrow\n      let teams = teamCount(people, narrow)");

function build(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-local-argument-")),file=join(dir,"app.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,source);
  execFileSync(gamma,["check",file],{encoding:"utf8"});
  return file;
}

function compare(a,b,expected) {
  const r=spawnSync(gamma,["refine",a,b,"--json"],{encoding:"utf8",timeout:30000});
  assert.ifError(r.error);
  const p=JSON.parse(r.stdout);
  assert.equal(r.status,({proved:0,changed:1,unverified:2})[p.status],r.stderr);
  if (expected) {
    assert.equal(p.status,"proved",p.error);
    assert(p.normalizations.includes("a local alias"));
    assert(p.proven.includes("freshDecisionEquivalence"));
    assert.equal(p.enforcement,"included");
  } else assert.notEqual(p.status,"proved");
}

test("naming the route keeps the command and displayed amount on every allowed count",async t=>{
  const a=build(t,source),b=build(t,named);
  compare(a,b,true);
  compare(b,a,true);
  const review=JSON.parse(execFileSync(gamma,["review",a,b,"--json"],{encoding:"utf8",timeout:90000,maxBuffer:4<<20}));
  assert.equal(review.status,"preserved");
  for (const file of [a,b]) {
    const {bindings:{cleanupMachine:m,cleanupViews:v}}=await compile(gamma,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"review",nowMs:()=>0});
    try {
      for (let n=0;n<=120;n++) for (const narrow of [true,false]) {
        const id=n+"-"+narrow,start={site:"hill",date:"Saturday",captain:"desk"};
        store.createInstance(m,id,start);
        const claim=()=>store.claimPendingOutbox(id,0,m.protocol.command);
        const [read,...others]=claim();
        assert.equal(read.kind,"Desk.count");
        assert(!others.length);
        assert(store.dispatchEvent(m,id,{kind:"Desk.count::SignedUp",payload:n,
          claimGen:read.claimGen,attemptId:read.attemptId}).accepted);
        if (!n) {
          assert.deepEqual(v.v1(store.getState(id).state),{message:"No volunteers",teams:0});
          assert(!claim().length);
          continue;
        }
        assert(store.dispatchEvent(m,id,{kind:"Choose",payload:{narrow}}).accepted);
        const teams=Math.ceil(n/(narrow ? 2 : 4));
        assert.deepEqual(v.v1(store.getState(id).state),{message:"Texting",teams});
        const [message,...extra]=claim();
        assert(!extra.length);
        assert.equal(message.kind,"Phone.text");
        assert.deepEqual(message.payload,{to:"desk",site:"hill",date:"Saturday",teams});
      }
    } finally { store.close(); }
  }
});

const choices=`module Select
version 1
type Item { left: Int, right: Int }
fn total(a: Int,b: Int) -> Int { a + b }
event { Pick(Item) }
states v1 { Open terminal Closed(Int) }
machine Select(backup: Item) {
  init() => enter Open
  state Open {
    on Pick(x) => {
      let sum = total(x.left, x.left)
      enter Closed(sum)
    }
  }
}`;

test("the helper may repeat the same read. A changed operand remains a difference",t=>{
  const expanded=build(t,choices);
  const letRead=choices.replace("let sum = total(x.left, x.left)","let earlier = x.left let sum = total(earlier, earlier)");
  compare(expanded,build(t,letRead),true);
  const inTail=choices.replace("let sum = total(x.left, x.left)\n      enter Closed(sum)","enter Closed(total(x.left, x.left))");
  compare(build(t,inTail),build(t,inTail.replace("enter Closed(total(x.left, x.left))","let first = x.left enter Closed(total(first, first))")),true);
  compare(expanded,build(t,letRead.replace("earlier = x.left","earlier = x.right")),false);
  compare(expanded,build(t,letRead.replace("total(earlier, earlier)","total(x.right, earlier)")),false);
  compare(expanded,build(t,letRead.replace("a + b","a - b")),false);
});

test("do not capture a name across a binding or discard later reads and failures",t=>{
  const at="let sum = total(x.left, x.left)";
  const cases=[
    ["let x = backup let sum = total(x.left, x.left)",
     "let saved = x.left let x = backup let sum = total(saved, saved)"],
    ["let sum = total(x.left, x.left) let next = x.right",
     "let saved = x.left let sum = total(saved, saved) let next = saved"],
    [at,"let bad = 1 / x.right let saved = x.left let sum = total(saved, saved)"],
    [at,"let saved = x.left let sum = total(saved, saved) let saved = x.right let actual = saved"],
  ];
  for (const [before,after] of cases) {
    const load=s=>build(t,choices.replace(at,s).replace("Closed(sum)",s.includes("let next") ?
      "Closed(next)" : s.includes("let actual") ? "Closed(actual)" : "Closed(sum)"));
    compare(load(before),load(after),false);
  }
});

test("a helper may read a copy that is also used beyond the next binding",async t=>{
  const before=choices.replace("let sum = total(x.left, x.left)\n      enter Closed(sum)",`let saved = x.left
      let sum = total(saved, x.right)
      if sum > 0 { enter Closed(saved) } else { enter Closed(x.right) }`);
  const direct=before.replace("total(saved, x.right)","total(x.left, x.right)");
  const a=build(t,before), b=build(t,direct);
  compare(a,b,true);
  compare(b,a,true);
  const altered=build(t,direct.replace("Closed(saved)","Closed(x.right)"));
  compare(a,altered,false);
  for (const file of [a,b,altered]) {
    const {bindings:{selectMachine:m}}=await compile(gamma,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"later",nowMs:()=>0});
    try {
      for (const left of [-4,0,6]) {
        const id=String(left);
        store.createInstance(m,id,{backup:{left:3,right:9}});
        assert(store.dispatchEvent(m,id,{kind:"Pick",payload:{left,right:2}}).accepted);
        assert.deepEqual(store.getState(id).state,{tag:"Closed",value:left+2>0 && file!==altered ? left:2});
      }
    } finally { store.close(); }
  }
});

test("using a saved value in a condition must keep its nested reads",t=>{
  const text=choices.replace("let sum = total(x.left, x.left)\n      enter Closed(sum)",`let saved = x.left
      if yes(saved) {
        if x.right > 0 { enter Closed(total(saved, x.right)) }
        else { enter Closed(0) }
      } else { enter Closed(x.right) }`).replace("event {","fn yes(n: Int) -> Bool { n > 0 }\nevent {");
  const a=build(t,text), b=build(t,text.replace("yes(saved)","yes(x.left)"));
  compare(a,b,true);
  compare(b,a,true);
  compare(a,build(t,text.replace("total(saved, x.right)","total(x.right, x.right)")),false);
});

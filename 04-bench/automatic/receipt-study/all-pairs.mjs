// Enumerate what a reader could see by changing one reply flag.
// The expected results come from integers. They don't call the guard,
// use the source plan, inspect certificates or read the generated code.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan,sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {checkedViewFields,proveReceiptViews} from "../../../compiler/bin/model/receipt-view-proof.mjs";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {receiptAsymmetry,checkedAsymmetry} from "../../../compiler/bin/model/receipt-asymmetry.mjs";
import {gamma} from "../choice-cases.mjs";

const words=[0,1,2,3];
const answer=(table,w)=>table & (1<<w)?"Open":"Closed";
const payload=w=>({left:!!(w&1),right:!!(w&2)});
const decode=r=>Number(r.left)+2*Number(r.right);
const text=n=>n===0?"false":n===15?"true":words.flatMap(w=>{
  if (!(n & (1<<w))) return [];
  return ["(r.left == "+!!(w&1)+" && r.right == "+!!(w&2)+")"];
}).join(" || ");

export function program(a,b) {
  return `module Locks
version 1
type Notice { left: Bool, right: Bool }
external Gate {
  send release(code: String, timeout: Duration) -> Done(Notice) | TimedOut | UncertainCrash
  send readonly check(code: String, timeout: Duration) -> Seen(Notice) | TimedOut
}
states v1 { Sending Looking terminal Open terminal Closed }
machine Locks(code: String) uses Gate {
  init() => { send Gate.release(code, timeout: 1s) enter Sending }
  state Sending {
    on Gate.release::Done(r) => {
      if ${text(a)} { enter Open } else { enter Closed }
    }
    on Gate.release::{TimedOut | UncertainCrash} => { send Gate.check(code, timeout: 1s) enter Looking }
  }
  state Looking {
    on Gate.check::Seen(r) => {
      if ${text(b)} { enter Open } else { enter Closed }
    }
    on Gate.check::TimedOut => enter Closed
  }
}
view v1 -> String { Sending | Looking => "Pending" Open => "Open" Closed => "Closed" }
`;
}

function expected(a,b) {
  const result=new Set();
  for (const w of words) if (answer(a,w)===answer(b,w)) {
    for (const [field,bit] of [["left",1],["right",2]]) {
      const x=w^bit;
      if (answer(a,x)!==answer(b,x))
        result.add([answer(a,w),answer(a,w)!==answer(a,x)?"direct":"recovered",field].join(" "));
    }
  }
  return result;
}

async function run(m,view,word,loss) {
  let now=47;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>now});
  const calls=[];
  try {
    const runner=createRunner(m,store,{execEmit:assert.fail,async execSend(c) {
      calls.push(c.kind);
      assert.deepEqual(c.payload,{code:"T1"});
      if (c.kind==="Gate.release") {
        if (loss) {now+=1000;return {tag:"TimedOut"};}
        return {tag:"Done",value:payload(word)};
      }
      assert.equal(c.kind,"Gate.check");
      assert.equal(now,1047);
      return {tag:"Seen",value:payload(word)};
    }});
    runner.create("one",{code:"T1"});
    await runner.pumpUntilQuiescent("one",4);
    assert.deepEqual(calls,loss?["Gate.release","Gate.check"]:["Gate.release"]);
    const result=runner.getState("one").state;
    assert.equal(result.tag,view(result));
    return view(result);
  } finally {store.close();}
}

// Both clocks are arbitrary in the proof. These guards are functions
// of the two flags only. The four concrete words give an exact oracle.
async function views(file,a,b,observations) {
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const fields=checkedViewFields(plan,p);
  const expect=a===b?"equal":a+b===15?"different":"open";
  const anchors=[...new Set(words.filter(w=>answer(a,w)===answer(b,w)).map(w=>answer(a,w)))];
  const covers=(x,y,v)=>words.every(w=>answer(x,w)!==v || answer(y,w)===v);
  let checked=0;
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const q={from:"Sending",direct:"Gate.release::Done",loss:"Gate.release::"+loss,
      checking:"Looking",recovered:"Gate.check::Seen"};
    const result=proveReceiptViews(p,plan,q,fields,observations);
    assert.equal(result.all,expect);
    assert.equal(result.outcomes[0].relation,expect);
    assert.deepEqual(result.implications,anchors.map(value=>({path:"v1",value,
      directToLookup:covers(a,b,value),lookupToDirect:covers(b,a,value)})));
    checked+=result.proof.expected.length;
  }
  return checked;
}

export async function compare(dir,a,b) {
  const file=join(dir,"locks.gamma");
  writeFileSync(file,program(a,b));
  const {bindings}=await compile(gamma,file);
  const observations=[];
  for (const w of words) {
    const read=loss=>run(bindings.locksMachine,bindings.locksViews.v1,w,loss);
    const x=await read(false),y=await read(true);
    assert.equal(x,answer(a,w));
    assert.equal(y,answer(b,w));
    observations.push({direct:[x],lookup:[y]});
  }
  const checked=await views(file,a,b,observations);
  const facts=sourceFacts(gamma,file);
  assert.equal(facts.status,"proved",facts.error);
  const r=await receiptAsymmetry(gamma,file,facts);
  assert.ok(["sampled","open"].includes(r?.status),a+"/"+b+" "+r?.error);
  const rows=checkedAsymmetry(r,facts);
  const full=expected(a,b),seen=[];
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const hits=new Set();
    for (const {sample:s,field,target} of rows.filter(x=>x.loss===loss)) {
      const {control:c}=s;
      const key=[target,c.changed,field.slice(6)].join(" ");
      assert.ok(full.has(key),key);
      assert.ok(!hits.has(key));
      hits.add(key);
      for (const pair of [c,s]) {
        const w=decode(pair.direct.history.inputs[0].event.payload);
        assert.deepEqual([pair.direct,pair.recovered].map(z=>z.ending.views.v1),[answer(a,w),answer(b,w)]);
      }
    }
    seen.push(hits);
  }
  assert.deepEqual(seen[0],seen[1]);
  return {a,b,checked,possible:full.size,seen:seen[0].size,absent:[...full.difference(seen[0])],replays:r.stats.replays};
}

if (import.meta.main) {
  const dir=mkdtempSync(join(tmpdir(),"receipt-logic-"));
  try {
    const results=[];
    for (let k=0;k<256;k++) results.push(await compare(dir,k>>4,k&15));
    const possible=results.filter(x=>x.possible),found=results.filter(x=>x.seen);
    const total=k=>results.reduce((n,x)=>n+x[k],0);
    const summary={programs:results.length,eligible:possible.length,found:found.length,
      solverAnswers:total("checked"),edits:total("possible"),observed:total("seen"),adapterRuns:8*results.length,replays:total("replays")};
    console.log(summary);
    assert.deepEqual(results.filter(r=>r.absent.length),[]);
  } finally {rmSync(dir,{recursive:true,force:true});}
}

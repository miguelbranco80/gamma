// All policies on three flags. Arithmetic truth tables are independent
// of the compiler, the generated decisions and the inferred constraints.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {inspectFact} from "../../../compiler/bin/model/invariant-samples.mjs";
import {checkedAsymmetry,receiptAsymmetry} from "../../../compiler/bin/model/receipt-asymmetry.mjs";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {gamma} from "../choice-cases.mjs";

export const fields=["top","side","base"];
const words=[0,1,2,3,4,5,6,7];
const policies=Array.from({length:256},(_,i)=>i);
const admitted=(n,w)=>(n>>w)&1;
const answer=(n,w)=>admitted(n,w)?"Open":"Closed";
const payload=w=>({top:!!(w&1),side:!!(w&2),base:!!(w&4)});
const decode=r=>Number(r.top)+2*Number(r.side)+4*Number(r.base);
const test=n=>n===0?"false":n===255?"true":words.filter(w=>admitted(n,w)).map(w=>
  "("+fields.map((field,i)=>"r."+field+" == "+!!(w&(1<<i))).join(" && ")+")").join(" || ");

export function program(a,b) {
  return `module Locks
version 1
type Notice { top: Bool, side: Bool, base: Bool }
external Gate {
  send release(code: String, timeout: Duration) -> Done(Notice) | TimedOut | UncertainCrash
  send readonly check(code: String, timeout: Duration) -> Seen(Notice) | TimedOut
}
states v1 { Sending Looking terminal Open terminal Closed }
machine Locks(code: String) uses Gate {
  init() => { send Gate.release(code, timeout: 1s) enter Sending }
  state Sending {
    on Gate.release::Done(r) => {
      if ${test(a)} { enter Open } else { enter Closed }
    }
    on Gate.release::{TimedOut | UncertainCrash} => { send Gate.check(code, timeout: 1s) enter Looking }
  }
  state Looking {
    on Gate.check::Seen(r) => {
      if ${test(b)} { enter Open } else { enter Closed }
    }
    on Gate.check::TimedOut => enter Closed
  }
}
view v1 -> String { Sending | Looking => "Pending" Open => "Open" Closed => "Closed" }
`;
}

// Every policy is installed once as the direct handler and once as
// lookup, in different builds. The unrelated other rule is its negation.
export function project(facts,n,route,triples=true) {
  const event=route?"Gate.check::Seen":"Gate.release::Done";
  return ["Closed","Open"].map((target,k)=>{
    const rule=facts.prerequisites.find(r=>r.event===event && r.target===target);
    const yes=w=>!rule || !rule.excluded && rule.facts.every(f=>!triples && f.op==="forbids" || !inspectFact({input:payload(w)},f));
    const accepts=words.reduce((mask,w)=>mask+(yes(w)?1<<w:0),0);
    const required=k?n:255^n;
    assert.equal(required&accepts,required,"A reported condition would forbid a real entry");
    return accepts;
  });
}

export async function run(bindings,w,lookup,read=x=>x) {
  let now=73;
  const calls=[];
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>now});
  try {
    const runner=createRunner(bindings.locksMachine,store,{execEmit:assert.fail,async execSend(c){
      calls.push(c.kind);
      assert.deepEqual(c.payload,{code:"Ticket-7"});
      if (c.kind==="Gate.release") {
        if (lookup) {now+=1000;return {tag:"TimedOut"};}
        return {tag:"Done",value:payload(w)};
      }
      assert.equal(c.kind,"Gate.check");
      assert.equal(now,1073);
      return {tag:"Seen",value:read(payload(w))};
    }});
    runner.create("ticket",{code:"Ticket-7"});
    await runner.pumpUntilQuiescent("ticket",4);
    assert.deepEqual(calls,lookup?["Gate.release","Gate.check"]:["Gate.release"]);
    const {state}=runner.getState("ticket");
    assert.equal(bindings.locksViews.v1(state),state.tag);
    return state.tag;
  } finally {store.close();}
}

export function comparisons(a,b,table) {
  const expected=new Set(),visible=new Set();
  let edges=0,found=0;
  for (const w of words) {
    const target=admitted(a,w);
    if (target!==admitted(b,w)) continue;
    for (const [i,field] of fields.entries()) {
      const x=w^(1<<i);
      if (admitted(a,x)===admitted(b,x)) continue;
      const direct=admitted(a,x)!==target;
      const key=[answer(a,w),direct?"direct":"recovered",field].join(" ");
      expected.add(key);
      edges++;
      if (!(table[direct?a:b][target] & (1<<x))) {
        visible.add(key);
        found++;
      }
    }
  }
  return {edges,found,expected,visible};
}

// Every pair of bits of a forbidden word agrees with some
// accepted word iff all three of its one-bit neighbors are accepted.
function closure(n) {
  let result=n;
  for (const w of words) if ([1,2,4].every(b=>admitted(n,w^b))) result|=1<<w;
  return result;
}

export function score(rows) {
  const table=rows.map(r=>r[0]);
  let exact=0,exactBoth=0,holes=0;
  for (const n of policies) {
    assert.deepEqual(table[n],rows[255^n][1]);
    const [closed,open]=table[n];
    exact+=Number(closed===(255^n))+Number(open===n);
    exactBoth+=Number(closed===(255^n) && open===n);
    for (const w of words) holes+=Number(!!(table[n][1-admitted(n,w)] & (1<<w)));
  }
  const summary={exact,exactBoth,holes,pairs:0,eligible:0,any:0,complete:0,
    edits:0,visible:0,edges:0,found:0,overEight:0};
  for (const a of policies) for (const b of policies) {
    const {edges,found,expected,visible}=comparisons(a,b,table);
    summary.pairs++;
    if (!expected.size) continue;
    summary.eligible++;
    if (expected.size>8) summary.overEight++;
    if (visible.size) summary.any++;
    if (expected.size===visible.size) summary.complete++;
    summary.edits+=expected.size;
    summary.visible+=visible.size;
    summary.edges+=edges;
    summary.found+=found;
  }
  return summary;
}

export async function enumerate(dir) {
  const rows=[],pairs=[];
  const file=join(dir,"locks.gamma");
  for (const n of policies) {
    writeFileSync(file,program(n,255^n));
    const f=sourceFacts(gamma,file);
    assert.equal(f.status,"proved",f.error);
    const {bindings}=await compile(gamma,file);
    for (const w of words) {
      assert.equal(decode(payload(w)),w);
      assert.equal(await run(bindings,w,false),answer(n,w));
      assert.equal(await run(bindings,w,true),answer(255^n,w));
    }
    const a=project(f,n,0,false),b=project(f,255^n,1,false);
    assert.deepEqual(a,[closure(255^n),closure(n)]);
    assert.deepEqual(b,a.toReversed());
    pairs.push([a,b]);
    rows.push([project(f,n,0),project(f,255^n,1)]);
  }
  return {pairs:score(pairs),triples:score(rows)};
}

// This part runs the comparison itself on selected whole programs.
// The projection above does not count 65,536 CLI or replay runs.
export async function matched(dir,a,b) {
  const file=join(dir,"compare.gamma");
  writeFileSync(file,program(a,b));
  const facts=sourceFacts(gamma,file);
  const result=await receiptAsymmetry(gamma,file,facts);
  assert.ok(["sampled","open"].includes(result?.status),result?.error);
  const rows=checkedAsymmetry(result,facts);
  const {expected}=comparisons(a,b,policies.map(n=>[255^n,n]));
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const found=new Set();
    for (const {sample:s,field,target} of rows.filter(r=>r.loss===loss)) {
      const name=field.slice(6);
      const key=[target,s.control.changed,name].join(" ");
      assert.ok(!found.has(key));
      found.add(key);
      const words=[];
      for (const pair of [s.control,s]) {
        const before=pair.direct.history.inputs[0].event.payload;
        const w=decode(before);
        assert.deepEqual(before,payload(w));
        assert.deepEqual(pair.recovered.history.inputs[1].event.payload,before);
        assert.deepEqual([pair.direct,pair.recovered].map(x=>x.ending.views.v1),[answer(a,w),answer(b,w)]);
        words.push(w);
      }
      assert.equal(words[0]^words[1],1<<fields.indexOf(name));
    }
    assert.deepEqual(found,expected,[a,b,loss].join(" "));
  }
  assert.equal(result.stats.replays,8*expected.size);
  return {keys:expected.size,histories:result.stats.replays};
}

if (import.meta.main) {
  const dir=mkdtempSync(join(tmpdir(),"three-flags-"));
  try {
    const result=await enumerate(dir);
    console.log(result);
    assert.deepEqual(result.pairs,{exact:332,exactBoth:118,holes:256,pairs:65536,eligible:65024,
      any:60976,complete:32208,edits:325440,visible:251064,edges:393216,found:294912,overEight:1040});
    assert.deepEqual(result.triples,{...result.pairs,exact:512,exactBoth:256,holes:0,
      any:65024,complete:65024,visible:325440,found:393216});
    const sample=[[0,0],[150,150],[150,105],[0,255],[0,15],[0,3],[0,1],[1,2],[1,7],
      [1,8],[3,29],[3,21],[7,46],[27,114],[150,0],[0,150],[255,150],[150,255]];
    const sizes=new Set();
    let histories=0;
    for (const [a,b] of sample) {
      const r=await matched(dir,a,b);
      sizes.add(r.keys);
      histories+=r.histories;
    }
    assert.deepEqual(sizes,new Set([0,1,2,3,4,5,6,7,8,9,12]));
    console.log({adapterRuns:4096,programsWithMatchedChecks:sample.length,histories});
  } finally {rmSync(dir,{recursive:true,force:true});}
}

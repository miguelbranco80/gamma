import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { arithmetic,inspect,sameValue } from "../../../compiler/bin/model/value-probe.mjs";
import { limits,splits } from "../../../compiler/bin/model/text-splits.mjs";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { invoke } from "../bare.mjs";

const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");

test("invert several appearances of a word without changing the result of the comparison",()=>{
  const add=(l,r)=>arithmetic("+",l,r);
  for (const word of ["","t","é","e\u0301","𝄞","🐦,🐦","a b","x,x,"]) {
    for (const copies of [2,3,4,7]) for (const separator of ["","/",": ","·"]) {
      const joined=Array(copies).fill(word).join(separator);
      const target="ref("+joined+")";
      const {result,pairs}=inspect(()=>{
        let text="ref(";
        for (let i=0;i<copies;i++) {
          if (i && separator) text=add(text,separator);
          text=add(text,"placeholder");
        }
        return sameValue(add(text,")"),target);
      });
      assert.equal(result,false);
      assert.ok(pairs.get("placeholder")?.has(word),target);
      assert.equal(inspect(()=>sameValue(word,word)).pairs.size,0);
    }
  }
  // A length alone is insufficient. Both copies have to match.
  const {pairs}=inspect(()=>sameValue(add("old","old"),"abcabd"));
  assert.equal(pairs.get("old"),undefined);
});

function setup(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-repeated-"));
  t.after(()=>rmSync(dir,{ recursive:true,force:true }));
  const file=join(dir,"app.gamma");
  writeFileSync(file,source);
  const run=invoke(dir,gamma,["verify",file,"--json"]);
  assert.equal(run.status,1,run.stdout.slice(0,280));
  const c=JSON.parse(run.stdout);
  assert.equal(c.status,"counterexample");
  return {file,result:c.claims[0].execution};
}

test("use repeated fields on a reply without manufacturing its attempt or claim",t=>{
  const {result:x}=setup(t,`module Parcel
version 1
external Hub {
  send readonly lookup(ticket: String,timeout: Duration) -> Found(String) | TimedOut
}
states v1 { Reading terminal Seen terminal Other }
machine Parcel(ticket: String) uses Hub {
  init() => { send Hub.lookup(ticket,timeout: 2s) enter Reading }
  state Reading {
    on Hub.lookup::Found(code) =>
      if "µ:" + code + "|" + code + "|" + code == "µ:č🚦|č🚦|č🚦" { enter Seen } else { enter Other }
    on Hub.lookup::TimedOut => enter Other
  }
}
contract { invariant no_match: always (!in Seen) }
`);
  assert.equal(x.status,"replayed",JSON.stringify(x).slice(0,500));
  assert.equal(x.inputs[1].event.payload,"č🚦");
  assert.equal(x.inputs[1].event.attemptId,x.rows[0].id);
  assert.equal(x.inputs[1].event.claimGen,x.rows[0].generation);
  assert.equal(x.observed.state,"Seen");
  assert.equal(x.proof.holds,false);
});

test("use the same field twice and a second independent field inside a single formatted answer",async t=>{
  const {file,result:x}=setup(t,`module Label
version 1
fn rare(x: String,y: String) -> Bool { x + "/" + y + "/" + x == "opaque-pair/query-key/opaque-pair" }
type Decision = Accept | Reject
states v1 { terminal Done(Decision) }
machine Label(x: String,y: String) { init() => enter Done(if rare(x,y) { Reject } else { Accept }) }
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }
contract { invariant accepted: always (view(v1) == "yes") }`);
  assert.equal(x.status,"replayed");
  assert.equal(x.proof.holds,false);
  assert.equal(x.text.answers,1);
  assert.ok(x.explored.text>=1);
  assert.deepEqual(x.inputs[0].init,{x:"opaque-pair",y:"query-key"});
  const {bindings:{labelMachine:m,labelViews:v}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"check",nowMs:()=>0});
  try {
    db.createInstance(m,"other",{x:"opaque-pair",y:"query-key"});
    assert.equal(v.v1(db.getState("other").state),"no");
  } finally { db.close(); }
});

test("every short binary target agrees with an independent enumeration of possible inputs",()=>{
  let words=[""];
  for (let i=0;i<4;i++) words=["",...words.flatMap(w=>["a"+w,"b"+w])];
  const literals=["a","b"];
  const patterns=["xx","xxx","xy","x0y","x1x","x00y1x","yxyx","1yx0y","1x1x1"];
  for (const pattern of patterns) for (const target of words) {
    const wanted=[];
    for (const x of words) for (const y of pattern.includes("y")?words:[""]) {
      const word=pattern.replaceAll("x",x).replaceAll("y",y).replaceAll("0","a").replaceAll("1","b");
      if (word===target) wanted.push(x+":"+y);
    }
    const stats={visits:0,answers:0,limited:false};
    const actual=[...splits({pieces:[...pattern],target},literals,stats)].map(m=>m.get("x")+":"+(m.get("y")??""));
    assert.equal(stats.limited,false);
    assert.deepEqual(actual.sort(),wanted.sort(),pattern+" = "+target);
  }
  const stats={visits:0,answers:0};
  const some=[...splits({pieces:["x","y"],target:"m".repeat(300)},[],stats)];
  assert.equal(stats.limited,true);
  assert.equal(some.length,limits.answers);
});

test("a proposed pair for a service reply must pass its actual guard",t=>{
  const source=`module Parcel
version 1
type Tag { owner_id:String, note:String }
external Desk {
  send readonly check(ticket: String,timeout: Duration) -> Tagged(Tag) | TimedOut
}
states v1 { Checking terminal Seen terminal Other }
machine Parcel(ticket: String) uses Desk {
  init() => { send Desk.check(ticket,timeout: 2s) enter Checking }
  state Checking {
    on Desk.check::Tagged(tag) =>
      if tag.owner_id + "/" + tag.note + "/" + tag.owner_id == "opaque-pair/query-key/opaque-pair" {
        enter Seen
      } else { enter Other }
    on Desk.check::TimedOut => enter Other
  }
}
contract {
  invariant no_match: always (!in Seen)
  enforce contents on Desk.check::Tagged(sent,answer) => answer.note != "unavailable"
}`;
  const answer=setup(t,source).result;
  assert.equal(answer.status,"replayed",JSON.stringify(answer).slice(0,400));
  assert.deepEqual(answer.inputs[1].event.payload,{ownerId:"opaque-pair",note:"query-key"});
  assert.equal(answer.inputs[1].event.claimGen,answer.rows[0].generation);
  const blocked=setup(t,source.replace('"unavailable"','"query-key"')).result;
  assert.equal(blocked.status,"unreplayed");
  assert.equal(blocked.proof,undefined);
  assert.ok(blocked.gaps.includes("ContractError"));
});

test("a copied argument from an earlier decision and a later payload can change together",async t=>{
  const source=`module Label
version 1
event { Complete(String) }
states v1 { Half(String) terminal Accepted terminal Rejected }
machine Label(x: String) {
  init() => enter Half(x)
  state Half(saved) {
    on Complete(y) =>
      if saved + "/" + y + "/" + saved == "opaque-pair/query-key/opaque-pair" {
        enter Rejected
      } else { enter Accepted }
  }
}
contract { invariant accepted: always (!in Rejected) }`;
  const {result:x}=setup(t,source);
  assert.equal(x.status,"replayed",JSON.stringify(x).slice(0,500));
  assert.deepEqual(x.inputs[0].init,{x:"opaque-pair"});
  assert.equal(x.inputs[1].event.payload,"query-key");
  // A transformation in a previous decision is not a direct copy.
  const {file,result:miss}=setup(t,source.replace("enter Half(x)",'enter Half("ord/" + x)')
    .replaceAll("opaque-pair","ord/opaque-pair"));
  assert.equal(miss.status,"unreplayed");
  assert.equal(miss.proof,undefined);
  const {bindings:{labelMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"separate",nowMs:()=>0});
  try {
    db.createInstance(m,"manual",{x:"opaque-pair"});
    db.dispatchEvent(m,"manual",{kind:"Complete",payload:"query-key"});
    assert.equal(db.getState("manual").state.tag,"Rejected");
  } finally { db.close(); }
});

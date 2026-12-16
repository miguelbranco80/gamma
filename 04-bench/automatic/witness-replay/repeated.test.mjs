import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { arithmetic,inspect,sameValue } from "../../../compiler/bin/model/value-probe.mjs";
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

test("two coordinated fields still give a real counterexample beyond one substitution",async t=>{
  const {file,result:x}=setup(t,`module Label
version 1
fn rare(x: String,y: String) -> Bool { x + "/" + y + "/" + x == "opaque-pair/query-key/opaque-pair" }
type Decision = Accept | Reject
states v1 { terminal Done(Decision) }
machine Label(x: String,y: String) { init() => enter Done(if rare(x,y) { Reject } else { Accept }) }
view v1 -> String { Done(d) => match d { Reject => "no" Accept => "yes" } }
contract { invariant accepted: always (view(v1) == "yes") }`);
  assert.equal(x.status,"unreplayed");
  assert.equal(x.proof,undefined);
  const {bindings:{labelMachine:m,labelViews:v}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"check",nowMs:()=>0});
  try {
    db.createInstance(m,"other",{x:"opaque-pair",y:"query-key"});
    assert.equal(v.v1(db.getState("other").state),"no");
  } finally { db.close(); }
});

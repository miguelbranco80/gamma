// Exercise the validator and the inductive facts separately. The sample
// checks the stored values after accepted and rejected edits alike.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {RefinementError,SqliteGammaStore} from "@gamma/runtime";
import {inductionPlan,sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {inspectFact} from "../../compiler/bin/model/invariant-samples.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {gamma,rerunProof} from "./choice-cases.mjs";

const radio=readFileSync(new URL("../exp13-radio/original.gamma",import.meta.url),"utf8");
const positions=["Opener","Feature","Closer"];
const count={programs:0,facts:0,unresolved:0,snapshots:0,checks:0,published:0,accepted:0,rejected:0};
const set=(position,revision,seconds,n)=>({
  kind:"Set"+position,payload:{sheet:{revision,seconds,intro:n,outro:n}}
});

for (const {id,source} of programs(radio)) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-domain-"));
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"inputs",nowMs:()=>0});
  try {
    const file=join(dir,"app.gamma");
    writeFileSync(file,source);
    const report=sourceFacts(gamma,file,dir);
    assert.equal(report.status,"proved",report.error);
    rerunProof(report,dir,["sat","unsat"]);
    const {bindings:{mixDeskMachine:m},digest}=await compile(gamma,file);
    assert.equal(digest,report.digest);
    const plan=inductionPlan(gamma,file,digest);
    const check=(key,slot)=>{
      const {state}=db.getState(key);
      const row=report.states.find(s=>s.tag===state.tag);
      assert.ok(row && !row.excluded);
      count.snapshots++;
      for (const fact of row.facts) {
        assert.equal(inspectFact({start:{slot},saved:state.value},fact),undefined,id+" "+JSON.stringify(fact));
        count.checks++;
      }
    };
    let input=plan.smt;
    const expected=[];
    for (const position of positions) {
      const h=plan.handlers.find(h=>h.event==="Set"+position);
      const n=h.vars["input.sheet.seconds"];
      const key="checks-"+position,slot=36;
      db.createInstance(m,key,{slot});
      check(key,slot);
      for (const seconds of [0,1,11,12,13,1199,1200,1201,Number.MAX_SAFE_INTEGER]) {
        const send=()=>db.dispatchEvent(m,key,set(position,1,seconds,0));
        const allowed=seconds>=12 && seconds<=1200;
        input+="\n(push 1)\n(assert (and "+h.domain+" "+h.inputNumbers+" (= "+n+" "+seconds+")))\n(check-sat)\n(pop 1)\n";
        expected.push(allowed?"sat":"unsat");
        if (allowed) { assert.equal(send().accepted,true); count.accepted++; }
        else { assert.throws(send,RefinementError); count.rejected++; }
        check(key,slot);
      }
    }
    const answers=execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
    assert.deepEqual(answers.trim().split(/\s+/),expected);
    for (const slot of [20,60,3600]) for (const seconds of [12,13,1200]) for (const fade of [0,4,10]) {
      const key=[slot,seconds,fade].join("-");
      db.createInstance(m,key,{slot});
      check(key,slot);
      for (const [i,pos] of positions.entries()) {
        db.dispatchEvent(m,key,set(pos,i+1,seconds,fade));
        check(key,slot);
      }
      const out=db.dispatchEvent(m,key,{kind:"Publish",payload:{opener:1,feature:2,closer:3}});
      assert.equal(out.state.tag,"Published");
      count.published++;
      check(key,slot);
    }
    count.programs++;
    count.unresolved+=report.stats.unresolved??0;
    const facts=report.states.map(s=>s.facts.length);
    count.facts+=facts.reduce((x,y)=>x+y,0);
    console.log(id,facts,report.stats.unresolved??0);
  } finally {
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
console.log(JSON.stringify(count));

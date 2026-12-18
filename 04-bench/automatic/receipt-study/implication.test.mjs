import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {predicate,inductionChanges,newPrerequisites} from "../../../compiler/bin/model/induction-text.mjs";
import {inspectFact} from "../../../compiler/bin/model/invariant-samples.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {compare,program} from "./all-pairs.mjs";

const solve=s=>execFileSync("z3",["-in","-smt2"],{input:s,encoding:"utf8"}).trim().split(/\s+/);
function proof(t,n) {
  const {file,dir}=fixture(t,program(0,n));
  const f=sourceFacts(gamma,file,dir);
  assert.equal(f.status,"proved",f.error);
  return {f,script:readFileSync(join(dir,f.proof.file),"utf8")};
}

test("the condition on each of the two exits agrees with the independent table on all four inputs",t=>{
  for (let n=0;n<16;n++) {
    const {f}=proof(t,n);
    for (const target of ["Open","Closed"]) {
      const rule=f.prerequisites.find(r=>r.event==="Gate.check::Seen" && r.target===target);
      for (let word=0;word<4;word++) {
        const input={left:!!(word&1),right:!!(word&2)};
        const admitted=!rule || !rule.excluded && rule.facts.every(x=>!inspectFact({input},x));
        assert.equal(admitted,!!(n&(1<<word))===(target==="Open"),JSON.stringify({n,target,word,rule}));
      }
    }
  }
});

test("swapping the two flags weakens one rule and strengthens another",t=>{
  const old=proof(t,2),next=proof(t,4);
  for (const [{f,script},a,b] of [[old,"left","right"],[next,"right","left"]]) {
    const rule=f.prerequisites.find(r=>r.target==="Closed" && r.event==="Gate.check::Seen");
    assert.deepEqual(rule.facts,[{a:"input."+a,op:"implies",b:"input."+b}]);
    assert.equal(predicate(rule.facts[0],"reply"),"(if reply."+a+" then reply."+b+")");
    assert.deepEqual(solve(script),["sat","unsat"]);
    const wrong=script.replace(/\(=> (x\d+) (x\d+)\)/,"(=> $2 $1)");
    assert.notEqual(wrong,script);
    assert.deepEqual(solve(wrong),["sat","sat"]);
  }
  for (const [changes,word] of [[inductionChanges(old.f,next.f),"left"],[newPrerequisites(old.f,next.f),"right"]])
    assert.ok(changes.some(c=>c.fact?.op==="implies" && c.fact.a==="input."+word));
});

test("contrasts include both directions, agreement, opposite outcomes and two conditional refusals",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"receipt-edits-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const [a,b] of [[0,2],[0,4],[2,0],[4,0],[2,4],[6,6],[6,9],[13,5],[11,15]]) {
    const r=await compare(dir,a,b);
    assert.deepEqual(r.absent,[]);
    assert.equal(r.seen>0,a!==b && a+b!==15);
  }
});

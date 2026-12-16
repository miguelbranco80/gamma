import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { checkCompletion, viewCompletion } from "../../compiler/bin/model/view-completion.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function review(t,file,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-completion-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"app.gamma"),source ?? stripped(file));
  if (!source) for (const dep of ["protocol","writer"])
    writeFileSync(join(dir,dep+".gamma"),stripped("04-bench/exp4-payments/"+dep+".gamma"));
  const run = invoke(dir,gamma,["review","app.gamma","--out","audit"]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const evidence = JSON.parse(readFileSync(join(dir,"audit","report.json"))).evidence;
  assert.equal(evidence.currentExecutions.status,"sampled",evidence.currentExecutions.error);
  return {versions:evidence.currentExecutions.viewCompletion.versions,output:run.stdout};
}

test("both payment versions, including the intermediate Posted answer, separate all three results",t=>{
  const {versions,output} = review(t,"04-bench/exp4-payments/payout.gamma");
  assert.match(output,/v2.status tells you whether this has finished.*"Pending".*"Posted"/);
  assert.deepEqual(versions.map(v=>[v.paths,v.pairs]),[[["v1.status"],12],[["v2.status"],12]]);
  for (const v of versions) {
    assert.equal(v.status,"separated");
    assert.deepEqual(v.patterns.filter(r=>r.done).map(r=>r.variant),["Cancelled","Declined","Paid"]);
    assert.equal(v.patterns.find(r=>r.tag==="Recording").match[v.version+".status"],
      v.version==="v1" ? "Pending" : "Posted");
  }
});

test("each version stands alone and two fields can distinguish what neither can alone",t=>{
  const body = stripped("04-bench/exp2-payout/intro/payout.gamma")+`
type Public { left_bit: Bool, right: Bool }
view v1 -> Public {
  Paying => Public { left_bit: false, right: false }
  Checking => Public { left_bit: true, right: true }
  Paid => Public { left_bit: false, right: true }
  NeedsReview => Public { left_bit: true, right: false }
}
view v2 -> String {
  Paying | Checking => "open"
  Paid | NeedsReview => "open"
}`;
  const {versions:[good,unknown],output} = review(t,null,body);
  assert.match(output,/v1.left_bit and v1.right together/);
  assert.equal(good.status,"separated");
  assert.equal(good.pairs,4);
  assert.equal(unknown.status,"open");
  assert.ok(["NeedsReview","Paid"].includes(unknown.terminal.tag));
  const changed = review(t,null,body.replace("Paid => Public { left_bit: false","Paid => Public { left_bit: true"));
  assert.equal(changed.versions[0].status,"open");
});

const executable = {
  views:{v1:true},
  layout:{states:{1:{A:null,B:null,End:"Choice"}},types:{Choice:["variants",{X:null,Y:null}]}},
  machine:{version:1,terminalTags:new Set(["End"]),source:{states:{A:{},B:{}}}},
};
function check(left,right) {
  return viewCompletion(executable,{automatic:{declaredTerminals:["End"]},
    projection:{views:{"v1.left_bit":left,"v1.right":right}}});
}

test("all 6,561 partial tables agree with enumerating the possible complete public answers",()=>{
  const values = [false,true,undefined];
  const patterns = values.flatMap(x=>values.map(y=>[x,y]));
  const possible = m => [[false,false],[false,true],[true,false],[true,true]]
    .filter(bits=>bits.every((v,i)=>m[i]===undefined || v===m[i]));
  let proved = 0;
  for (const a of patterns) for (const b of patterns) for (const x of patterns) for (const y of patterns) {
    const field = i=>({A:a[i],B:b[i],End:x[i]===undefined || y[i]===undefined ? undefined : {X:x[i],Y:y[i]}});
    // An incomplete return projection gives no fact for that field.
    const lose = v=>v.map((bit,i)=>x[i]===undefined || y[i]===undefined ? undefined : bit);
    const pending = new Set([...possible(a),...possible(b)].map(String));
    const collision = [...possible(lose(x)),...possible(lose(y))].some(bits=>pending.has(String(bits)));
    const [result] = check(field(0),field(1)).versions;
    assert.equal(result.status,collision?"open":"separated");
    proved+=Number(!collision);
  }
  assert.ok(proved>0);
});

test("reject incomplete constructor evidence and contradict the answer if execution differs",()=>{
  const full = {A:false,B:false,End:{X:true,Y:true}};
  const partial = {...full,End:{X:true}};
  assert.equal(check(partial,{}).versions[0].status,"open");
  const sample = bit=>({frame:{state:{tag:"End",value:{tag:"Y"}}},
    observation:{done:true,views:{v1:{leftBit:bit}}}});
  assert.equal(checkCompletion(check(full,{}),sample(true)),undefined);
  assert.equal(checkCompletion(check(full,{}),sample(false)).check,"view completion");
});

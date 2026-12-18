import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {inductionChanges,newPrerequisites,printInduction} from "../../../compiler/bin/model/induction-text.mjs";
import {sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {checkedAsymmetry,receiptAsymmetry} from "../../../compiler/bin/model/receipt-asymmetry.mjs";
import {receiptRequirementLines} from "../../../compiler/bin/model/receipt-asymmetry-text.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {matched,program,project,run} from "./three-flags.mjs";

const solve=s=>execFileSync("z3",["-in","-smt2"],{input:s,encoding:"utf8"}).trim().split(/\s+/);
const isTriple=f=>f.op==="forbids";
const odd=150; // Open on 001, 010, 100, 111.
function proof(t,code) {
  const {dir,file}=fixture(t,code);
  const f=sourceFacts(gamma,file,dir);
  assert.equal(f.status,"proved",f.error);
  return {dir,file,f};
}

test("both parity exits require all three bits and every single-bit proof mutant fails",t=>{
  const {dir,f}=proof(t,program(odd,0));
  assert.deepEqual(project(f,odd,0),[105,150]);
  const text=[];
  printInduction(f,x=>text.push(x));
  assert.match(text.join("\n"),/one or three true flags/);
  assert.match(text.join("\n"),/zero or two true flags/);
  const script=readFileSync(join(dir,f.proof.file),"utf8");
  assert.deepEqual(solve(script),["sat","unsat"]);
  const terms=[...script.matchAll(/\(not \(and(?: \(= x\d+ (?:true|false)\)){3}\)\)/g)];
  assert.equal(terms.length,8);
  let count=0;
  for (const term of terms) for (const bit of term[0].matchAll(/true|false/g)) {
    const at=term.index+bit.index;
    const wrong=script.slice(0,at)+(bit[0]==="true"?"false":"true")+script.slice(at+bit[0].length);
    assert.deepEqual(solve(wrong),["sat","sat"]);
    count++;
  }
  assert.equal(count,24);
});

test("a smaller condition can retain an earlier exclusion, reversing one sign cannot",t=>{
  const check=n=>proof(t,program(n,0)).f;
  const a=check(254),b=check(253),c=check(252);
  for (const identical of [a,structuredClone(a)]) {
    assert.deepEqual(inductionChanges(a,identical),[]);
    assert.deepEqual(newPrerequisites(a,identical),[]);
  }
  const changes=(fn,x,y)=>fn(x,y).filter(x=>x.fact && isTriple(x.fact));
  assert.deepEqual(changes(inductionChanges,a,b).map(x=>x.fact.values),[[false,false,false]]);
  assert.deepEqual(changes(newPrerequisites,a,b).map(x=>x.fact.values),[[false,false,true]]);
  assert.deepEqual(changes(inductionChanges,a,c),[]);
  assert.ok(!c.prerequisites.some(r=>r.facts.some(isTriple)));
  const four=program(255,0).replace("base: Bool","base: Bool, spare: Bool")
    .replace("if true","if r.top || r.side || r.base || r.spare");
  assert.ok(!proof(t,four).f.prerequisites.some(r=>r.facts.some(isTriple)));
  // A separate route to the same target defeats the three-bit test.
  const bypass=program(odd,0).replace("base: Bool","base: Bool, tagNo: String")
    .replace("if (r.top","if r.tagNo == code { enter Open } else if (r.top");
  const {f}=proof(t,bypass);
  assert.ok(!f.prerequisites.some(r=>r.target==="Open" && r.facts.some(isTriple)));
});

test("the short finding ties the named edit to both of the unchanged flags",t=>{
  const {file,dir}=fixture(t,program(odd,0)),out=join(dir,"audit");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const lines=receiptRequirementLines(e,out,true);
  assert.equal(lines.length,4);
  assert.ok(receiptRequirementLines(e,out).some(s=>s.includes("6 comparisons in the report. Showing 2.")));
  for (const line of lines) assert.ok(text.includes(line),text);
  for (const name of ["top","side","base"]) assert.ok(lines[0].includes(name+" = "),lines[0]);
  assert.match(lines[0],/ for Closed when /);
  assert.match(lines[2],/changed only the direct answer/);
  const stale=structuredClone(e);
  const values=stale.receiptAsymmetry.rows[0].required.fact.values;
  values[2]=!values[2];
  assert.deepEqual(receiptRequirementLines(stale,out,true),[]);
  writeFileSync(join(out,"current",e.currentInduction.proof.file),"(check-sat)");
  assert.deepEqual(receiptRequirementLines(e,out,true),[]);
});

test("twelve distinctions per loss fit and executable guards still exclude a proposed edit",async t=>{
  const code=program(odd,0)+"\ncontract { enforce frozen on Gate.release::Done(k,r) => !r.base }\n";
  const {dir,f,file}=proof(t,code);
  const report=await receiptAsymmetry(gamma,file,f);
  assert.ok(["sampled","open"].includes(report.status),report.error);
  const rows=checkedAsymmetry(report,f,dir);
  assert.ok(!rows.some(q=>q.field==="input.base"));
  assert.ok(report.gaps.includes("ContractError"));
  assert.deepEqual(await matched(dir,27,114),{keys:12,histories:96});
});

test("equal tables require equal receipts, a changed adapter breaks all eight examples",async t=>{
  const {file}=fixture(t,program(odd,odd));
  const {bindings}=await compile(gamma,file);
  for (let w=0;w<8;w++) {
    const direct=await run(bindings,w,false);
    assert.equal(await run(bindings,w,true),direct);
    assert.notEqual(await run(bindings,w,true,r=>({...r,base:!r.base})),direct);
  }
});

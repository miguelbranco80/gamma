// Compare the original syntax and both selected exits. Deliberately
// change the compiler's projection only. Keep the executable unchanged.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {gamma} from "./choice-cases.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkSourceGuards as compare,watchingGuards} from "../../compiler/bin/model/guard-source.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {inductionPlan,sourceFacts} from "../../compiler/bin/model/induction.mjs";

function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-guard-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

const raw=file=>JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
function path(dir,cond,{params="value: Int",init="",before=""}={}) {
  const file=join(dir,"branch.gamma");
  writeFileSync(file,`module Branch
version 1
states v1 { terminal Done(Int) }
machine Branch(${params}) {
  init(${init}) => {
    ${before}
    if ${cond} { enter Done(1) } else { enter Done(0) }
  }
}
`);
  return file;
}

function edit(plan,old,replacement) {
  assert.ok(plan.smt.includes(old),old);
  return {...plan,smt:plan.smt.replaceAll(old,replacement)};
}

test("one integer at either end of the test matters even when samples miss it",async t=>{
  const dir=temp(t);
  for (const n of [0,7,7123123123123]) {
    const file=path(dir,"value > "+n);
    const p=raw(file),op="(> x1 "+n+")";
    assert.equal(compare(p).checked,1);
    assert.throws(()=>compare(edit(p,op,"(>= x1 "+n+")")),new RegExp("start.value="+n+"(,|$)"));
    assert.throws(()=>compare(edit(p,op,"(< x1 "+n+")")),CoverageError);
    assert.equal(compare(edit(p,op,"(>= x1 "+(n+1)+")")).checked,1);
    const {machine}=await enforcedProgram(gamma,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"guards",nowMs:()=>0});
    try {
      for (const value of [n-1,n,n+1]) {
        store.createInstance(machine,String(value),{value});
        assert.equal(store.getState(String(value)).state.value,Number(value>n));
      }
    } finally {store.close();}
  }
});

test("all six integer comparisons have different meanings",t=>{
  const dir=temp(t);
  const plans=["<","<=","==","!=",">=",">"].map(op=>
    raw(path(dir,"value "+op+" limit",{init:"limit: Int",params:"value: Int, other: Int"})));
  for (const p of plans) for (const q of plans) {
    if (p===q) assert.equal(compare(p).checked,1);
    else assert.throws(()=>compare({...p,guardSource:q.guardSource}),CoverageError);
  }
  const p=plans.at(-1);
  assert.equal(compare(edit(p,"(> x3 x0)","(< x0 x3)")).checked,1);
  assert.throws(()=>compare(edit(p,"(> x3 x0)","(> x3 x2)")),CoverageError);
});

test("arithmetic, branches, declaration order and projected assumptions are checked separately",async t=>{
  const dir=temp(t);
  const p=raw(path(dir,"value > edge",{init:"limit: Int",before:"let edge = limit + 7"}));
  assert.equal(compare(p).checked,1);
  assert.throws(()=>compare(edit(p,"(+ x0 7)","(- x0 7)")),CoverageError);
  const bad=edit(p,"(> x2 ","(>= x2 ");
  await assert.rejects(watchingGuards(async()=>{
    try { compare(bad); } catch {}
  }),CoverageError);
  for (const change of [
    h=>h.domain="false",h=>h.valid="false",h=>h.routes[1].when="true",
    h=>h.routes[0].when="false",h=>h.vars["start.value"]="x0",
    h=>h.routes.reverse(),h=>h.routes.pop(),h=>h.routes[0].when="true) (assert false",
  ]) {
    const q=structuredClone(p);
    change(q.handlers[0]);
    assert.throws(()=>compare(q),CoverageError);
  }
  assert.throws(()=>compare({...p,smt:p.smt+"(assert false)\n"}),CoverageError);
  const empty=raw(path(dir,"c > 0",{before:`let a = value + 9007199254740991
    let b = a + 9007199254740991
    let c = b + 9007199254740991`}));
  const r=compare(empty);
  assert.equal(r.checked,0);
  assert.deepEqual(r.proof.expected,["unsat","unsat"]);
});

test("a whole reply must match every order field, including packs",t=>{
  const dir=temp(t);
  const file=resolve(import.meta.dirname,"../exp15-counter/original.gamma");
  const p=raw(file),h=p.handlers.find(h=>h.event==="Room.print::Filed");
  const eq="(= "+h.vars["input.order.packs"]+" "+h.vars["saved.order.packs"]+")";
  const r=compare(p,dir);
  assert.equal(r.checked,5);
  assert.equal(r.branches,5);
  const proof=join(dir,r.proof.file);
  assert.equal(hash(readFileSync(proof)),r.proof.digest);
  assert.deepEqual(execFileSync("z3",[proof],{encoding:"utf8"}).trim().split(/\s+/),r.proof.expected);
  assert.throws(()=>compare(edit(p,eq,"true")),/Room.print::Filed/);
});

test("a wrong guard stops raw inference and the CLI before it credits a proof",t=>{
  const dir=temp(t),file=path(dir,"value > 7123123123123"),bad=join(dir,"broken.mjs");
  writeFileSync(bad,`#!/usr/bin/env node
import {spawnSync} from "node:child_process";
const args=process.argv.slice(2);
const r=spawnSync(${JSON.stringify(gamma)},args,{encoding:"utf8",maxBuffer:16<<20});
process.stdout.write(args[0]==="__induction-plan"?r.stdout.replaceAll("(> x1 7123123123123)","(>= x1 7123123123123)"):r.stdout);
process.stderr.write(r.stderr);
process.exitCode=r.status;
`,{mode:0o755});
  assert.throws(()=>inductionPlan(bad,file),CoverageError);
  assert.throws(()=>sourceFacts(bad,file),CoverageError);
  const cli=resolve(import.meta.dirname,"../../compiler/bin/review.mjs");
  const r=spawnSync(process.execPath,[cli,bad,file,"--json"],{encoding:"utf8",maxBuffer:16<<20});
  assert.equal(r.status,1,r.stderr);
  const report=JSON.parse(r.stdout);
  assert.equal(report.status,"failed",report.error);
  assert.match(report.error,/start.value=7123123123123/);
  assert.equal(report.evidence.currentInduction,undefined);
});

test("short circuits and nested choices only require arithmetic on the taken path",t=>{
  const dir=temp(t);
  const file=path(dir,"value == 0 || 77 / value < 0");
  const p=raw(file);
  assert.equal(compare(p).checked,1);
  // Equality is the only difference. Eagerly requiring nonzero
  // denominators would hide it from the comparison.
  const narrowed=structuredClone(p);
  narrowed.handlers[0].valid="(distinct x1 0)";
  assert.throws(()=>compare(narrowed),/start.value=0/);

  const body=readFileSync(file,"utf8").replace("enter Done(1)",
    "if value == -2 { enter Done(2) } else { enter Done(1) }");
  writeFileSync(file,body);
  const q=raw(file);
  assert.equal(q.handlers[0].routes.length,3);
  assert.equal(compare(q).checked,1);
  q.handlers[0].routes[0].when="false";
  assert.throws(()=>compare(q),/start.value=-2/);
});

test("a nested call uses its defining module and evaluates its arguments in the caller",async t=>{
  const dir=temp(t),file=join(dir,"gates.gamma");
  writeFileSync(join(dir,"edges.gamma"),`module Edges
version 1

fn before(a: Int, b: Int) -> Bool {
  a < b
}
fn later(a: Int, b: Int) -> Bool {
  let x = a + 1
  before(b, x)
}
`);
  writeFileSync(file,`module Gates
version 1
use "./edges.gamma"
fn before(a: Int, b: Int) -> Bool { a >= b }
states v1 { terminal Done(Int) }
machine Gates(a: Int, b: Int) {
  init() => if Edges.later(b, a) { enter Done(1) } else { enter Done(0) }
}
`);
  const p=raw(file);
  assert.equal(compare(p).checked,1);
  assert.throws(()=>compare(edit(p,"(< x1 t","(>= x1 t")),CoverageError);
  // Swap both operands while leaving the declarations and body in place.
  const swapped=structuredClone(p);
  swapped.guardSource[0].tree.guard[3].reverse();
  assert.throws(()=>compare(swapped),CoverageError);
  const {machine}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"call",nowMs:()=>0});
  try {
    for (const [a,b] of [[5,3],[3,3],[3,5]]) {
      const id=a+"/"+b;
      store.createInstance(machine,id,{a,b});
      assert.equal(store.getState(id).state.value,Number(a<=b));
    }
  } finally {store.close();}
});

test("a number computed inside a record changes a nested choice",()=>{
  const file=resolve(import.meta.dirname,"../tint/tint.gamma");
  const p=raw(file),h=p.handlers.find(h=>h.event==="Meter.read::Measured");
  const pair=h.vars["input.daylight"]+" "+h.vars["input.shop"]+")";
  const checked=compare(p);
  assert.ok(checked.rows.some(r=>r.at.includes(h.event) && r.difference==="unsat" && r.domain==="sat"));
  // Either equal reading gives the same maximum. Reversing the
  // preference elsewhere can turn an accepted batch into a rejection.
  assert.equal(compare(edit(p,"(>= "+pair,"(> "+pair)).checked,checked.checked);
  assert.throws(()=>compare(edit(p,"(>= "+pair,"(<= "+pair)),/Meter.read::Measured/);
});

test("an absent order imposes neither a tag nor a positive amount on its missing payload",async t=>{
  const file=join(temp(t),"sort.gamma");
  writeFileSync(file,`module Sort
version 1

type Positive = Nat where self > 0
type Slot = Full(Positive) | Standby
states v1 { terminal Done(Int) }
machine Sort() {
  init(order: Option<Slot>) => match order {
    Some(job) => match job {
      Full(n) => if n > 3 { enter Done(3) } else { enter Done(2) }
      Standby => enter Done(1)
    }
    None => enter Done(0)
  }
}
`);
  const p=raw(file),h=p.handlers[0];
  const current=compare(p);
  assert.equal(current.checked,1);
  assert.deepEqual(current.proof.expected,["sat","unsat"]);
  // x3 marks Some. x1 and x2 are the two possible inner tags.
  assert.equal(h.vars["init.order.#isSome"],"x3");
  assert.equal(h.vars["init.order.#Some.#as_Full"],"x0");
  assert.throws(()=>compare(edit(p,"(> x0 3)","(>= x0 3)")),/#as_Full=3/);
  for (const extra of ["(> x0 0)","(or x1 x2)","(not (and x1 x2))"]) {
    const q=structuredClone(p);
    q.handlers[0].valid=extra;
    assert.throws(()=>compare(q),CoverageError);
  }
  const q=structuredClone(p);
  q.handlers[0].routes[3].when="(and (not x3) x1)";
  assert.throws(()=>compare(q),/#isSome=false/);
  const {machine}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"missing",nowMs:()=>0});
  const some=value=>({tag:"Some",value}),full=value=>some({tag:"Full",value});
  try {
    for (const [i,order] of [{tag:"None"},some({tag:"Standby"}),full(3),full(4)].entries()) {
      store.createInstance(machine,String(i),{order});
      assert.equal(store.getState(String(i)).state.value,i);
    }
  } finally {store.close();}
});

test("a reply while both checks are live can neither skip nor repeat the other tag",()=>{
  const file=resolve(import.meta.dirname,"../exp2-payout/payout.gamma");
  const p=raw(file),h=p.handlers.find(x=>x.event==="Checks.run_budget::Pass");
  assert.ok(compare(p).rows.some(r=>r.at.includes(h.event) && r.difference==="unsat"));
  const bit=h.vars["saved.compliance.#isSome"];
  assert.ok(bit && h.routes[1].when.includes(bit));
  h.routes[1].when=h.routes[1].when.replace(bit,h.vars["saved.budget.#isSome"]);
  assert.throws(()=>compare(p),/Checks.run_budget::Pass/);
});

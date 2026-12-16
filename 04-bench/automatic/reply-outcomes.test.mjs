import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { orderReplies } from "../../compiler/bin/model/order-replies.mjs";
import { replay } from "../../compiler/bin/model/order-samples.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const timing = readFileSync(join(import.meta.dirname,"timing/safe.gamma"),"utf8");
function setup(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-value-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  return {dir,file,async run(play=replay) {
    const p = await program(gamma,file,await program(gamma,file));
    return orderReplies(gamma,file,p,[],play,{differences:[]},()=>assert.fail("Not an order difference"));
  }};
}
function rules(c) {
  const r = c.outcomes;
  assert.equal(c.status,"checked",c.error);
  assert.equal(r.proof.parent,c.proof.digest,r.error);
  assert.equal(c.checks.find(row=>row.check===r.parentCheck).status,"proved");
  assert.deepEqual(r.cases.map(x=>x.relation),["A < B","A = B","A > B"]);
  for (const item of r.cases) {
    const expected = r.proof.expected;
    assert.equal(expected[item.possible],item.status==="excluded"?"unsat":"sat");
    if (item.status!=="proved") continue;
    assert.equal(expected[item.differentTag],"unsat");
    assert.equal(item.example.state.tag,item.tag);
    if (item.value) assert.equal(expected[item.tried.find(x=>x.name===item.value).index],"unsat");
  }
  return r.cases.map(x=>x.tag ? x.tag+(x.value?"("+x.value+")":"") : x.status);
}

test("the source can explain a consistent rule without knowing who should win",async t=>{
  for (const [cmp,expected] of [
    ["b > a",["First(B - A)","Tie","Second(A - B)"]],
    ["a > b",["Second(A - B)","Tie","First(B - A)"]],
    ["a <= b",["First(B - A)","First(0)","Second(A - B)"]]
  ]) {
    const c = await setup(t,timing.replace("a < b",cmp)).run();
    assert.deepEqual(rules(c),expected);
    assert.equal(c.outcomes.explored.executions,6);
    const [left,tie,right] = c.outcomes.cases.map(r=>r.example.views.v1);
    assert.deepEqual(left,{result:cmp==="a > b"?"Lane 2":"Lane 1",margin:cmp==="a > b"?-1:1});
    assert.deepEqual(tie,{result:cmp==="a <= b"?"Lane 1":"Tie",margin:0});
    assert.deepEqual(right,{result:cmp==="a > b"?"Lane 1":"Lane 2",margin:cmp==="a > b"?-1:1});
  }
});

test("a single exception defeats the field rule and has a concrete second example",async t=>{
  const rare = timing.replace("slow - fast","if slow - fast == 60000 && slow + fast == 60200 { 0 } else { slow - fast }");
  const {file,dir} = setup(t,rare), out = join(dir,"review");
  const text = invoke(dir,gamma,["review",file,"--out",out]).stdout;
  assert.match(text,/A < B → First \(tag only\)/);
  assert.match(text,/Value differs from B - A when 100, 60100 give 0/);
  const c = JSON.parse(readFileSync(join(out,"report.json"))).evidence.orders.orderCheck;
  assert.deepEqual(rules(c),["First","Tie","Second"]);
  const r = c.outcomes;
  assert.deepEqual(r.cases[2].exception.example.inputs,[60100,100]);
  assert.equal(r.cases[2].exception.example.views.v1.margin,0);
  const input = readFileSync(join(out,"current",r.proof.file));
  assert.equal(createHash("sha256").update(input).digest("hex"),r.proof.digest);
  const z3 = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
  assert.equal(z3.status,0,z3.stderr);
  assert.deepEqual(z3.stdout.trim().split(/\r?\n/),r.proof.expected);
  const different = timing.replace("a < b","a < b && b - a != 60000");
  const variable = await setup(t,different).run();
  assert.deepEqual(rules(variable),["varies","Tie","varies"]);
  assert.equal(variable.outcomes.cases[0].other.state.tag,"Tie");
});

const stock = `module Count
version 1
type Quantity = Int where self >= 1 && self <= 100
external Depot {
  send readonly stock(aisle: Int, timeout: Duration) -> Counted(Quantity) | TimedOut
}
states v1 { Adding { seen: Bool, qty: Quantity } terminal Total(Int) terminal Check }
machine Count() uses Depot {
  init() => {
    send Depot.stock(20, timeout: 5s)
    send Depot.stock(30, timeout: 5s)
    enter Adding { seen: false, qty: 1 }
  }
  state Adding(s) {
    on Depot.stock::TimedOut => enter Check
    on Depot.stock::Counted(q) => if s.seen {
      enter Total(q + s.qty)
    } else { stay Adding { seen: true, qty: q } }
  }
}`;

test("summing two stock counts, a restricted input and a changed stored claim",async t=>{
  const {run} = setup(t,stock);
  assert.deepEqual(rules(await run()),Array(3).fill("Total(A + B)"));
  const fixed = await setup(t,stock.replace("self <= 100","self <= 1")).run();
  assert.deepEqual(rules(fixed),["excluded","Total(A + B)","excluded"]);
  const race = stock.replace("q + s.qty","q");
  const {dir,file} = setup(t,race);
  const out = join(dir,"review");
  invoke(dir,gamma,["review",file,"--out",out]);
  const diff = JSON.parse(readFileSync(join(out,"report.json"))).evidence.orders.orderCheck;
  assert.equal(diff.checks[0].status,"different");
  assert.equal(diff.outcomes,undefined);
  let n = 0;
  const c = await run((p,s,rev)=>replay(p,{...s,inspect:(runner,result)=>{
    if (++n>2) runner.store.db.prepare("UPDATE outbox SET timeout_ms=40").run();
    s.inspect(runner,result);
  }},rev));
  assert.ok(n>2);
  assert.match(c.error,/stored request and adapter call/);
  assert.ok(!c.checks.some(s=>s.status==="proved"));
  assert.equal(c.outcomes,undefined);
});

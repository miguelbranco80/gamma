import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { batchControl } from "../../compiler/bin/model/batch-control.mjs";
import { batchOrigins } from "../../compiler/bin/model/batch-origins.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
const swap = returns.replace("stay First(s)","stay First { a: s.b, b: s.a }");
const crates = readFileSync(join(import.meta.dirname,"../automatic/crates.gamma"),"utf8");
const press = `module Press
version 1
type Sheet { part_no: Int, glossy: Bool }
external Printer {
  send print(job: Sheet, timeout: Duration) -> Ready | TimedOut | UncertainCrash
}
states v1 { Busy(Sheet) terminal Complete }
machine Press(number: Int) uses Printer {
  init(want_gloss: Bool) => {
    let a = Sheet { part_no: number, glossy: want_gloss }
    let b = Sheet { part_no: 8, glossy: false }
    send Printer.print(a, timeout: 1s)
    send Printer.print(b, timeout: 1s)
    enter Busy(a)
  }
  state Busy(s) {
    on Printer.print::Ready => enter Complete
    on Printer.print::{TimedOut | UncertainCrash} => {
      send Printer.print(s, timeout: 1s)
      stay Busy(s)
    }
  }
}`;

async function analyze(t,source,status="proved") {
  const dir = mkdtempSync(join(tmpdir(),"gamma-origin-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"model.gamma");
  writeFileSync(file,source);
  const plan = inductionPlan(gamma,file), batch = await writeBatches(gamma,file,plan.digest);
  assert.equal(batch.status,"explored",batch.reason);
  const control = await batchControl(gamma,file,batch);
  assert.equal(control.status,"proved",control.reason);
  const g = control.origins;
  assert.equal(g.status,status,g.reason);
  if (status!=="proved") assert.equal(g.nodes,undefined);
  return {file,plan,batch,control,g};
}

function visit(g,i,slot,reply) {
  const a = g.nodes[i].steps.find(s=>s.slot===slot && s.reply===reply);
  assert.ok(a);
  return a.to;
}

// Reference answers from the independently scripted SQLite runs in origins.test.mjs.
test("follow all retries, siblings and terminal sets of answers by input or literal",async t=>{
  for (const [source,size,choices,answers,must] of [
    [returns,7,24,["01","1"],[1]], [swap,11,36,["0","01","1"],[]],
    [crates,19,87,["0","01","012","02"],[0]]
  ]) {
    const {g} = await analyze(t,source);
    assert.deepEqual([g.nodes.length,g.edges,g.checkedPairs],[size,choices,size]);
    assert.deepEqual(g.endings.map(e=>e.answered.join("")).sort(),answers);
    assert.deepEqual(g.required,must);
    if (source===crates) {
      assert.deepEqual(g.bodies,["amber","blue","coral"].map(value=>({stamp:{value}})));
    } else {
      assert.deepEqual(g.bodies,[{code:{from:"start.first"}},{code:{from:"start.second"}}]);
      const loss = visit(g,0,1,"TimedOut");
      assert.deepEqual(g.nodes[loss].pending,[0,0]);
      const next = visit(g,loss,0,"Filed");
      assert.deepEqual(g.nodes[next].pending,source===swap ? [0] : [1]);
      const end = visit(g,next,0,"Filed");
      assert.deepEqual(g.nodes[end].answered,source===swap ? [0] : [0,1]);
    }
  }
});

test("equal argument values can collapse the example without merging symbolic inputs",async t=>{
  const {file,batch} = await analyze(t,returns);
  // Form the equal-input quotient. batchControl must replay every
  // edge on the real compiled decisions for this new input.
  const [a,b] = [batch.init.first,batch.init.second];
  assert.notEqual(a,b);
  const changed = JSON.parse(JSON.stringify(batch),(_,v)=>v===b ? a : v);
  changed.bodies.length=1;
  const seen = new Map(), nodes = [];
  const projection = changed.nodes.map(n=>{
    if (n.answered.length) n.answered=[0];
    const key = JSON.stringify([n.state,n.pending,n.answered]);
    if (!seen.has(key)) seen.set(key,nodes.push(n)-1);
    return seen.get(key);
  });
  changed.nodes=nodes;
  changed.edges=0;
  for (const n of nodes) for (const e of n.steps) {
    e.to=projection[e.to];
    changed.edges++;
  }
  const c = await batchControl(gamma,file,changed);
  assert.equal(c.status,"proved",c.reason);
  assert.equal(c.origins.checkedPairs,7);
  assert.equal(nodes.length,3);
  assert.deepEqual(c.origins.required,[1]);
  const one = await analyze(t,returns.replace("code: second","code: first"));
  assert.equal(one.g.bodies.length,1);
  assert.deepEqual(one.g.required,[0]);
});

test("schema, init input, negative controls and whole-record copies",async t=>{
  const {g} = await analyze(t,press);
  assert.deepEqual(g.bodies,[
    {"job.glossy":{from:"init.want_gloss"},"job.partNo":{from:"start.number"}},
    {"job.glossy":{value:false},"job.partNo":{value:8}}
  ]);
  assert.deepEqual(g.required,[]);
  const call = "send Printer.print(s, timeout: 1s)";
  const alternate = "send Printer.print(Sheet { part_no: 4, glossy: false }, timeout: 1s)";
  const fresh = await analyze(t,press.replace(call,alternate));
  assert.equal(fresh.g.bodies.length,3);
  assert.ok(fresh.g.endings.some(n=>n.answered.join("")==="2"));
  await analyze(t,press.replace(call+"\n      stay Busy(s)",
    "if number == 9999 { "+alternate+" stay Busy(s) } else { "+call+" stay Busy(s) }"),"unsupported");
  await analyze(t,press.replace("part_no: number","part_no: number + 1"),"unsupported");
  await analyze(t,returns.replace("s.a.code, timeout",'s.a.code + "!", timeout'),"unsupported");
});

test("an empty nonterminal queue supplies no completion claim",async t=>{
  const {g,control} = await analyze(t,press.replace("on Printer.print::Ready => enter Complete","ignore Printer.print::Ready"));
  assert.ok(control.idle.length);
  assert.deepEqual(g.endings,[]);
  assert.deepEqual(g.required,[]);
});

test("losing a projected field or changing the source of a later command blocks the claim",async t=>{
  const {file,plan,batch,control} = await analyze(t,returns);
  const p = await program(gamma,file);
  const timed = h=>h.from==="First" && h.event.endsWith("::TimedOut");
  for (const [edit,status] of [
    [h=>delete h.routes[0].sends[0].shape["sent.code"],"unsupported"],
    [h=>delete h.routes[0].sends[0].fields["sent.code"],"unsupported"],
    [h=>delete h.routes[0].updates["saved.a.code"],"unsupported"],
    [h=>h.routes[0].sends[0].fields["sent.code"]=h.vars["saved.b.code"],"disagreement"],
    [h=>h.routes[0].updates["saved.a.code"]=h.vars["saved.b.code"],"disagreement"]
  ]) {
    const copy = structuredClone(plan);
    edit(copy.handlers.find(timed));
    const x = batchOrigins(p,copy,control,batch);
    assert.equal(x.status,status,x.reason);
    assert.equal(x.nodes,undefined);
  }
  assert.equal(batchOrigins(p,{...plan,digest:"other"},control,batch).status,"open");
});

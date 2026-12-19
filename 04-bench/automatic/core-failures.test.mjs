import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFileSync,writeFileSync } from "node:fs";
import { review } from "../../compiler/bin/core/review.mjs";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { locate } from "../../compiler/bin/core/failure.mjs";
import { load } from "../../compiler/bin/core/load.mjs";
import { bindings } from "../../compiler/bin/core/bindings.mjs";
import { fixture,gamma,rerunProof } from "./choice-cases.mjs";

const source = `module Divide
version 1
event { Pick(Bool) }
states v1 { Ready(Int) terminal Done(Int) }
machine Divide(size: Int) {
  init() => enter Ready(size)
  state Ready(n) {
    on Pick(first) => {
      let size2 = n + 1
      if first { enter Done(2 / n) } else { enter Done(3 / size2) }
    }
  }
}`;
const required = ["calculations"];
const evaluations = u=>u.questions.filter(q=>q.kind === "evaluation");
const read = (out,t)=>JSON.parse(readFileSync(join(out,t.file))).observed;

test("the saved number and the delivered branch separate three failures on two lines",async t=>{
  const {file,dir} = fixture(t,source);
  const out = join(dir,"run");
  const report = await review(gamma,file,{required,out});
  const [u] = report.subjects;
  assert.equal(report.status,"unverified");
  const rows = evaluations(u);
  assert.deepEqual(rows.map(q=>q.line),[9,10,10]);
  assert.equal(rows[1].label,rows[2].label);
  for (const [i,q] of rows.entries()) {
    assert.equal(q.symbolic,"possible");
    assert.equal(q.status,"refuted");
    assert.equal(q.relatedFailures,undefined);
    assert.equal(q.executions.length,1);
    const [w] = q.executions;
    assert.equal(w.phase,"decision");
    assert.equal(w.attribution,"site");
    const trace = u.traces[w.trace], run = read(out,trace);
    assert.equal(run.reopened,true);
    const {attempt,rolledBack} = run.history.at(-1);
    assert.equal(rolledBack,true);
    assert.equal(attempt.state.value,[Number.MAX_SAFE_INTEGER,0,-1][i]);
    assert.equal(attempt.event.payload,i !== 2);
    assert.deepEqual(attempt.state,run.checkpoints.at(-1).current.state);
    assert.deepEqual(attempt.event,run.history.at(-1).input.event);
    assert.match(w.error.message,i ? /division by zero/ : /safe integer range/);
    assert.deepEqual(trace.failure.candidates,[q.id]);
    assert.equal(trace.failure.site,q.id);
    const proof = u.proofs[trace.failure.proof];
    const answers = ["sat",...rows.flatMap((_,j)=>i === j ? ["sat","unsat"] : ["unsat","sat"])];
    rerunProof({proof},out,answers);
  }
  const check = ()=>recheck(gamma,file,{required,recheck:out});
  assert.equal((await check()).recheck.status,"reproduced");
  const trace = u.traces[rows[2].executions[0].trace];
  const record = JSON.parse(readFileSync(join(out,trace.file)));
  record.observed.history.at(-1).attempt.event.payload = true;
  writeFileSync(join(out,trace.file),JSON.stringify(record,null,2)+"\n");
  assert.equal((await check()).recheck.status,"mismatch");
});

test("two failed predicates on the same input leave one real rollback and two candidates",async t=>{
  const {file} = fixture(t,source.replace("n + 1","9 / n")
    .replace("if first { enter Done(2 / n) } else { enter Done(3 / size2) }","enter Done(2 / n)"));
  const r = await review(gamma,file);
  const [u] = r.subjects;
  const rows = evaluations(u), failed = u.traces.filter(t=>t.failure);
  assert.equal(r.status,"unverified");
  assert.equal(failed.length,1);
  const [trace] = failed;
  assert.ok(r.failures.some(f=>f.id === "run-"+trace.index));
  assert.deepEqual(trace.failure.candidates,rows.map(q=>q.id));
  assert.equal(trace.failure.site,undefined);
  for (const q of rows) {
    assert.equal(q.status,"possible");
    assert.equal(q.executions,undefined);
    assert.deepEqual(q.search.failures,[trace.index]);
    assert.equal(q.relatedFailures[0].attribution,"handler");
  }
});

test("a missing input, opaque check or decision outside the handler cannot identify a site",t=>{
  const {file} = fixture(t,source);
  const {graph} = load(gamma,file);
  const call = {phase:"decision",state:{tag:"Ready",value:-1},event:{kind:"Pick",payload:false}};
  const find = overrides=>locate(graph,{...call,...overrides});
  assert.equal(find({}).site,"eval/1/2");
  assert.equal(find({event:{kind:"Pick"}}).site,undefined);
  assert.equal(find({phase:"delivery"}).site,undefined);
  assert.equal(find({phase:"commit"}).site,undefined);
  assert.deepEqual(find({event:{kind:"Pick",payload:true}}).candidates,[]);
  graph.sites[2].site.safe = null;
  assert.deepEqual(find({}).candidates,["eval/1/2"]);
  assert.equal(find({}).site,undefined);
});

test("wire names and presence bits constrain only active values",()=>{
  const vars = Object.fromEntries(["input.#isSome","input.#Some.lot_size","saved.#is_A",
    "saved.#as_A","saved.#is_B","saved.#as_B","start.id"].map(k=>[k,k]));
  assert.deepEqual(bindings({vars},{input:{tag:"Some",value:{lotSize:3}},saved:{tag:"B",value:5}}),
    {"input.#isSome":true,"input.#Some.lot_size":3,"saved.#is_A":false,"saved.#is_B":true,"saved.#as_B":5});
  assert.deepEqual(bindings({vars},{input:{tag:"None"}}),{"input.#isSome":false});
  assert.deepEqual(bindings({vars},{input:{}}),{});
});

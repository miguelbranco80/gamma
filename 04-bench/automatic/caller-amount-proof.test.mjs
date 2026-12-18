import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import test from "node:test";
import {callerPair,checkedPair} from "../../compiler/bin/model/caller-amount-proof.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {variants} from "../auto-holdout/fresh/warehouse/variants.mjs";
import {openAtlas} from "../field-trial/atlas.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const {files}=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"../field-trial/replay.mjs"),"packet"]));
const law=q=>q.rows.filter(r=>r.min || r.max);
function prove(file,operation,sent) {
  const plan=inductionPlan(gamma,file);
  const q=callerPair(plan,operation,sent);
  assert.ok(checkedPair(q));
  const answers=execFileSync("z3",["-in","-smt2"],{input:q.script,encoding:"utf8"}).trim().split(/\s+/);
  assert.deepEqual(answers,q.proof.expected);
  const bad=structuredClone(q);
  bad.rows[0].min=!bad.rows[0].min;
  assert.equal(checkedPair(bad),false);
  plan.handlers.pop();
  assert.throws(()=>callerPair(plan,operation,sent),CoverageError);
  return law(q);
}

// The expected numbers come from independent histories. Several
// corrections straddle a store reopen. Irrelevant entries in between
// break a proof about the unfiltered stream.
for (const [name,which,op,expected] of [
  ["baseline","previous","min",2],["2ee88a2a2979","first","min",1],["d37d82fe53b8","previous","max",3]
]) test(name+" uses the "+which+" and current matching counts",async t=>{
  const {file,dir}=fixture(t,files[name+".gamma"]);
  const rows=prove(file,"Atlas.submit","sent.entry.birds");
  assert.equal(rows.length,1);
  const [r]=rows;
  assert.equal(r.which,which);
  assert.deepEqual(r.key,{input:"input.species",start:"start.species"});
  assert.deepEqual(r.different,["input.observer"]);
  assert.deepEqual([r.min,r.max],[op==="min",op==="max"]);
  const {bindings:b}=await compile(gamma,file);
  const atlas=openAtlas(join(dir,"atlas.db"),{write:"timeoutAfter"});
  const open=()=>b.createCensus({db:join(dir,"desk.db"),externals:{Atlas:atlas.Atlas}});
  let client=open();
  const count=(observer,birds,species="tern")=>client.count("row",{observer,birds,species});
  try {
    client.create("row",{survey:"lake",species:"tern",gap:20});
    count("A",1);
    count("A",8);
    await client.close();
    client=open();
    count("A",2);
    count("C",19,"owl");
    count("B",3);
    count("A",7);
    await client.runner.pumpUntilQuiescent("row",3);
    assert.equal(atlas.calls.length,2);
    assert.equal(atlas.calls[0].args.entry.birds,expected);
    assert.deepEqual(atlas.rows().map(x=>x.entry.birds),[expected]);
    assert.equal(b.censusViews.v1(client.get("row").state).birds.value,expected);
  } finally {await client.close();atlas.close();}
});

test("changing a proved minimum to a maximum admits a counterexample",t=>{
  const {file}=fixture(t,files["baseline.gamma"]);
  const q=callerPair(inductionPlan(gamma,file),"Atlas.submit","sent.entry.birds");
  const script=q.script.replaceAll("(ite (<= pairValue","(ite (>= pairValue");
  const result=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);
  assert.ok(result.some((answer,i)=>answer==="sat" && q.proof.expected[i]==="unsat"));
});

test("warehouse preserves the first scan and requires another badge",async t=>{
  for (const [id,same,low,correction] of [
    ["original",[],[],[18]],["repeat-scan",[18],[],[]],["one-sided",[],[18],[18]]
  ]) {
    const {file}=fixture(t,variants.find(v=>v.id===id).source);
    const rows=prove(file,"Inventory.post","sent.units");
    const [r]=rows;
    assert.equal(r.which,"first");
    assert.deepEqual(r.key,{input:"input.bin",start:"start.bin"});
    assert.deepEqual(r.different,id==="repeat-scan"?[]:["input.badge"]);
    assert.deepEqual([r.min,r.max],[id!=="one-sided",true]);
    const {bindings:b}=await compile(gamma,file);
    for (const [extra,expected] of [
      [[["A",18]],same],[[["B",17]],low],[[["A",25],["B",18]],correction]
    ]) {
      const calls=[];
      const app=b.createStocktake({db:":memory:",externals:{Inventory:{
        async post(x) {calls.push(x.units);return {tag:"Accepted"};}
      }}});
      try {
        app.create("job",{sheet:"CC-3",bin:"F-17"});
        for (const [badge,units] of [["A",18],...extra]) app.count("job",{badge,units,bin:"F-17"});
        await app.runner.pump("job");
        assert.deepEqual(calls,expected,id);
      } finally {await app.close();}
    }
  }
});

test("a retry from a reply handler cannot inherit the original caller proof",t=>{
  const {file}=fixture(t,variants.find(v=>v.id==="resend").source);
  assert.equal(callerPair(inductionPlan(gamma,file),"Inventory.post","sent.units"),undefined);
});

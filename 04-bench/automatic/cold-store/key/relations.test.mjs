import assert from "node:assert/strict";
import test from "node:test";
import {enforcedProgram} from "../../../../compiler/bin/model/compare-rules.mjs";
import {corrections} from "../../../../compiler/bin/model/correction-history.mjs";
import {checkCorrection,proveCorrection} from "../../../../compiler/bin/model/correction-proof.mjs";
import {inductionPlan} from "../../../../compiler/bin/model/induction.mjs";
import {solve} from "../../../../compiler/bin/model/source-prefix.mjs";
import {fixture,gamma} from "../../choice-cases.mjs";
import {variants} from "../variants.mjs";
import {broken,cases,failures,names} from "./casebook.mjs";

for (const [i,name] of names.entries()) test("separate limits and choice · "+name,async t=>{
  const {file}=fixture(t,variants[name]),p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest);
  const [topic,...other]=corrections(plan,p);
  assert.ok(topic && !other.length && topic.choices.length===1);
  const q=proveCorrection(plan,p,topic,topic.choices[0]);
  const [r]=q.claim.rows;
  assert.ok(r.unique && r.possible && r.exact && !r.alternative);
  assert.deepEqual(solve(q.script,{bytes:8<<20}).split("\n"),q.proof.expected);
  assert.equal(checkCorrection(q),true);

  // The key and these independent arithmetic checks never enter the query.
  const observations=cases.map(([first,changes,room,writes])=>[changes.at(-1)??first,room,writes[i]]);
  const missed=new Set(observations.flatMap(args=>broken(...args)));
  assert.deepEqual(missed,new Set(failures[name]));
  const expected={field:"input",atMostLatest:!missed.has("order"),atMostReply:!missed.has("space"),
    oneOf:!missed.has("source"),atLeastLatest:observations.every(([order,,sent])=>sent>=order),
    atLeastReply:observations.every(([,room,sent])=>sent>=room)};
  assert.deepEqual(r.relations,[expected]);
  for (const key of Object.keys(expected).slice(1)) {
    r.relations[0][key]=!expected[key];
    assert.equal(checkCorrection(q),false);
    r.relations[0][key]=expected[key];
  }
});

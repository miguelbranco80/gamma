import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {splitMatches} from "../../compiler/bin/model/split-replay.mjs";
import {splitLines} from "../../compiler/bin/model/split-text.mjs";
import {groups,roster} from "../exp14-split/oracle.mjs";
import {applyEdit,edits} from "../exp14-split/edits.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=readFileSync(new URL("../exp14-split/workshop.gamma",import.meta.url),"utf8");
const edit=name=>applyEdit(source,edits.find(([k])=>k===name));

async function rule(t,code) {
  const {file}=fixture(t,code);
  const plan=inductionPlan(gamma,file,undefined,{events:true}),h=plan.handlers.find(x=>x.event);
  const p=await enforcedProgram(gamma,file);
  const {claim,script,expected,questions}=eventRule(plan,p,h);
  const cells=claim.cells;
  const run=spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(run.stdout.trim().split("\n"),expected);
  return {plan,h,cells,script,split:cells[0].split,question:questions?.get(0)};
}

test("a third calculation agrees with enumeration on every admissible workshop input",async t=>{
  const {split,script}=await rule(t,source);
  assert.ok(script.includes("(declare-const splitU Int)") && script.includes("(declare-const splitV Int)"));
  const other=(await rule(t,edit("aisle-first"))).split;
  const spare=(await rule(t,edit("spare-kit"))).split;
  let cases=0,swaps=0;
  for (const args of groups()) {
    const {signups,...start}=args, vars={input:{signups},start};
    const v=roster(args);
    assert.ok(splitMatches(split,vars,v));
    assert.ok(splitMatches(other,vars,roster(args,"aisle")));
    assert.ok(splitMatches(spare,vars,roster({...args,kits:Math.max(0,start.kits-1)})));
    assert.ok(!splitMatches(split,vars,{...v,waiting:v.waiting+1}));
    if (v.window!==v.aisle) {
      assert.ok(!splitMatches(split,vars,{...v,window:v.aisle,aisle:v.window}));
      swaps++;
    }
    cases++;
  }
  assert.equal(cases,10829);
  assert.ok(swaps>1000);
});

test("competing integer allocations falsify the wrong priority without any owner claim",async t=>{
  const {plan,h,cells,split}=await rule(t,source);
  const advertise=edit=>{
    const candidate=structuredClone(cells);
    edit(candidate[0].split);
    return ()=>proveCases(plan,h,candidate);
  };
  for (const order of ["balanced-second","first","second"]) {
    assert.throws(advertise(x=>x.order=order),/conflicting event rule/);
  }
  assert.throws(advertise(x=>x.remainder.sign=-1),/conflicting event rule/);
  assert.throws(advertise(x=>x.parts[0].limit=100),/Unrelated allocation/);
  assert.throws(advertise(x=>x.parts[0].field=x.parts[1].field));
  assert.throws(advertise(x=>delete x.capacity));
  assert.throws(advertise(x=>x.order="other"));
  assert.throws(advertise(x=>x.remainder.field=x.parts[1].field));
  const text=splitLines(split).join("\n");
  assert.match(text,/next.window ≤ start.windowSeats/);
  assert.match(text,/next.aisle ≤ start.aisleSeats/);
  assert.match(text,/next.window \+ next.aisle ≤ start.kits/);
  assert.match(text,/input.signups/);
  assert.match(text,/larger next.window/);
  assert.match(text,/next.waiting = target − total/);
});

test("the proof speaks only about displayed constraints",async t=>{
  const noKits=await rule(t,edit("ignore-kits"));
  assert.ok(noKits.split);
  assert.doesNotMatch(splitLines(noKits.split).join(" "),/kits/);
  const lost=await rule(t,edit("drop-overflow"));
  assert.equal(lost.split,undefined);
  assert.equal(lost.question.violation,"limits");
  const missing=await rule(t,edit("miscount"));
  assert.equal(missing.split.remainder,undefined);
  assert.equal(missing.question.violation,"difference");
  const misleading=await rule(t,edit("hide-one"));
  assert.deepEqual(misleading.split,(await rule(t,source)).split);
});

test("names and sign conventions cannot choose the target",async t=>{
  const changed=source.replace("waiting: Nat","residual: Int").replaceAll("waiting","residual")
    .replace("group.signups - seated","seated - group.signups")
    .replaceAll("signups","textbooks").replaceAll("aisle","green")
    .replaceAll("window","blue").replaceAll("kits","yardsticks");
  const {split}=await rule(t,changed);
  assert.deepEqual(split.target,["field","input.textbooks","number"]);
  assert.deepEqual(split.remainder,{field:"saved.residual",sign:-1});
  const ambiguous=source.replace("group.signups - seated","0");
  const result=await rule(t,ambiguous);
  assert.equal(result.split,undefined);
  assert.equal(result.question,undefined);
});

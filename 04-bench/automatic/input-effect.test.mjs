import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {checkedInputEffects,inputEffectLines,inputEffects} from "../../compiler/bin/model/input-effect.mjs";
import {proveInputEffects} from "../../compiler/bin/model/input-effect-proof.mjs";
import {auditInputPair} from "../../compiler/bin/model/input-effect-replay.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {expected} from "../exp13-radio/oracle.mjs";
import {applyEdit,edits} from "../exp14-split/edits.mjs";
import {roster} from "../exp14-split/oracle.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const workshop=readFileSync(new URL("../exp14-split/workshop.gamma",import.meta.url),"utf8");
const radio=readFileSync(new URL("../exp13-radio/original.gamma",import.meta.url),"utf8");
const edit=id=>applyEdit(workshop,edits.find(e=>e[0]===id));
const independent=pairs=>pairs.filter(t=>!t.changed).map(t=>t.field);

async function run(t,source) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true}), p=await enforcedProgram(gamma,file);
  const h=plan.handlers.find(x=>x.routes.some(r=>p.machine.terminalTags.has(r.to)));
  const {digest}=plan,direct=true;
  const report=await eventRules(gamma,file,digest,dir,{direct});
  const row=checkedRules(report,digest,{direct}).find(r=>r.event===h.event);
  assert.ok(row,report.error??JSON.stringify(report.rows.map(r=>r.reason)));
  let fresh;
  const verified=()=>fresh??=enforcedProgram(gamma,file,p);
  const inspect=(r,out)=>inputEffects(plan,p,verified,h,r,out);
  assert.ok(row.inputEffects);
  const pairs=checkedInputEffects(JSON.parse(JSON.stringify(row)),digest);
  return {plan,p,h,row,dir,digest,pairs,inspect};
}

test("the cap matters until the workshop drops it, including when a kit is reserved",async t=>{
  for (const id of ["original","spare-kit","ignore-kits","same-split"]) {
    const {row,pairs,dir,digest}=await run(t,id==="original"?workshop:edit(id));
    assert.equal(pairs.length,4,id);
    assert.deepEqual(independent(pairs),id==="ignore-kits"?["start.kits"]:[]);
    const answers=pairs.flatMap(x=>["sat",x.changed?"sat":"unsat"]);
    rerunProof(row.inputEffects,dir,["unsat","sat",...answers]);
    assert.equal(inputEffectLines(row,digest).join(" ").includes("start.kits"),id==="ignore-kits");
    for (const pair of pairs) for (const {inputs,state} of [pair.before,pair.after]) {
      const [{init},{event}]=inputs;
      const kits=id==="ignore-kits"?12:id==="spare-kit"?Math.max(init.kits-1,0):init.kits;
      assert.deepEqual(state.value,roster({...init,...event.payload,kits}));
    }
  }
});

test("the unused end of a sheet changes, while a revision alone can prevent publication",async t=>{
  for (const {id,source} of programs(radio).filter(x=>["original","m11","m15"].includes(x.id))) {
    const {pairs,dir,row}=await run(t,source);
    assert.equal(pairs.length,16,id);
    assert.deepEqual(independent(pairs),[id==="m11"?"saved.closer.intro":"saved.closer.outro","saved.opener.intro"]);
    rerunProof(row.inputEffects,dir,["unsat","sat",...pairs.flatMap(x=>["sat",x.changed?"sat":"unsat"])]);
    for (const pair of pairs) {
      const [x,y]=auditInputPair(row,pair);
      assert.notEqual(x,y);
      assert.equal(pair.before.state.tag,"Published");
      const revision=pair.field.startsWith("input.") || pair.field.endsWith(".revision");
      assert.equal(pair.after.state.tag,revision?"Editing":"Published");
      if (id==="m11") continue;
      for (const {inputs,state} of [pair.before,pair.after]) {
        const history=inputs.slice(1).map(({event:{kind,payload}})=>kind==="Publish"?
          {publish:payload}:{position:kind.slice(3).toLowerCase(),...payload.sheet});
        const answer=expected(inputs[0].init.slot,history);
        if (revision && state.tag==="Editing") assert.equal(answer.status,"Open");
        else assert.deepEqual(state.value,answer);
      }
    }
  }
});

const gate=`module Gate
version 1
type Small = Nat where self <= 6
type Fixed = Nat where self == 3
event { Finish { count: Small, noise: Small, fixed: Fixed, swap: Bool } }
states v1 { Pending terminal Done(Nat) }
machine Gate {
  init() => enter Pending
  state Pending { on Finish(e) => {
    if e.swap { enter Done(e.count + e.noise - e.noise) } else { enter Done(e.count) }
  } }
}
`;

test("cancellation and equal exits preserve the stored answer, a fixed component gets no credit",async t=>{
  const {pairs}=await run(t,gate);
  assert.deepEqual(pairs.map(x=>x.field),["input.count","input.noise","input.swap"]);
  assert.deepEqual(independent(pairs),["input.noise","input.swap"]);
  const other=await run(t,gate.replace("enter Done(e.count)","enter Done(e.count + 1)"));
  assert.deepEqual(independent(other.pairs),["input.noise"]);
});

test("an unused but potentially failing calculation, or a broken validator, blocks publication",async t=>{
  const unsafe=gate.replace("fixed: Fixed","fixed: Nat").replace("if e.swap","let unneeded = e.fixed + 1\n    if e.swap");
  for (const source of [unsafe,gate.replace("Done(Nat)","Done(Fixed)")]) {
    const {file}=fixture(t,source);
    const plan=inductionPlan(gamma,file,undefined,{events:true}),p=await enforcedProgram(gamma,file);
    const h=plan.handlers.at(-1);
    assert.equal(proveInputEffects(plan,p,h),undefined);
  }
});

test("unreachable pairs cannot demonstrate an effect or non-effect",async t=>{
  const frozen=gate.replace("Pending terminal","Pending(Small) terminal")
    .replace("enter Pending","enter Pending(0)").replace("state Pending","state Pending(n)")
    .replaceAll("e.count","e.count + n");
  const {pairs}=await run(t,frozen);
  assert.deepEqual(pairs.map(x=>x.field),["input.count","input.noise","input.swap"]);
});

test("a large threshold still has a witness and tied fields are never advertised as free",async t=>{
  const linked=`module Score
version 1
type Points = Nat where self <= 1000
type Ticket { face: Points, copy: Points }
type Confirmed = Ticket where self.face == self.copy
event { Score { ticket: Confirmed, extra_credit: Points, scratch: Points } }
states v1 { Waiting terminal Recorded(Nat) }
machine Score {
  init() => enter Waiting
  state Waiting {
    on Score(e) => {
      let bonus = if e.extra_credit >= 700 { 1 } else { 0 }
      enter Recorded(e.ticket.face + bonus + e.scratch - e.scratch)
    }
  }
}
`;
  const {pairs,row}=await run(t,linked);
  assert.deepEqual(independent(pairs),["input.scratch"]);
  assert.equal(pairs.length,2);
  const bonus=pairs.find(x=>x.field==="input.extra_credit");
  const [lo,hi]=auditInputPair(row,bonus).sort((a,b)=>a-b);
  assert.ok(lo<700 && hi>=700);
});

test("a field used only on a stay can leave completion and terminal data unchanged",async t=>{
  const partial=gate.replace("Pending terminal","Pending(Small) terminal")
    .replace("enter Pending","enter Pending(0)").replace("state Pending","state Pending(n)")
    .replace("enter Done(e.count)","stay Pending(e.noise)");
  const {pairs}=await run(t,partial);
  assert.deepEqual(independent(pairs),["input.noise"]);
  const swap=pairs.find(x=>x.field==="input.swap");
  assert.equal(swap.before.state.tag,"Done");
  assert.equal(swap.after.state.tag,"Pending");
});

test("changed reports, a second varied input and a corrupted SQLite result are rejected",async t=>{
  const {row,digest,plan,p,h,inspect}=await run(t,edit("ignore-kits"));
  assert.equal(checkedInputEffects(row,digest).length,4);
  for (const mutate of [
    x=>x.inputEffects.pairs.pop(),
    x=>x.inputEffects.pairs[0].changed=false,
    x=>x.inputEffects.proof.expected[0]="sat",
    x=>x.inputEffects.pairs[0].after.state.value.aisle++,
    x=>x.inputEffects.pairs[0].field="start.kits",
    x=>x.claim.cells[0].equations.outputs.pop(),
    x=>x.complete=false,
  ]) {
    const r=structuredClone(row);
    mutate(r);
    assert.deepEqual(inputEffectLines(r,digest),[]);
  }
  const bad=structuredClone(row.inputEffects.pairs[0]);
  bad.before.context.kits++;
  assert.throws(()=>auditInputPair(row,bad));
  const changed=structuredClone(plan);
  changed.handlers.at(-1).sites.pop();
  assert.throws(()=>proveInputEffects(changed,p,changed.handlers.at(-1)),/changed effects/);
  await assert.rejects(()=>inputEffects(changed,p,undefined,changed.handlers.at(-1),row),/changed effects/);
  const layout={...p.layout,context:{...p.layout.context,extra:"Nat"}};
  assert.throws(()=>proveInputEffects(plan,{...p,layout},h),/projection/);
  assert.equal(await inspect({...row,complete:false}),undefined);
  const proto=SqliteGammaStore.prototype, persist=proto.persistTransitionInTx;
  let writes=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    persist.apply(this,args);
    writes+=this.db.prepare("UPDATE envelopes SET state_json=json_set(state_json,'$.value.aisle',99) "+
      "WHERE json_extract(state_json,'$.tag')='Closed'").run().changes;
  });
  await assert.rejects(()=>inspect(row),/SQLite/);
  assert.ok(writes);
});

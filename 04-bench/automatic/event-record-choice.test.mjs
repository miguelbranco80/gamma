import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {branches} from "../../compiler/bin/model/decision-rows.mjs";
import {countEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const radio=readFileSync(new URL("../exp13-radio/original.gamma",import.meta.url),"utf8");
const ledger=`module Ledger
version 1
type Bid { points: Nat, bidder_id: String, token: Nat }
type Positive = Bid where self.points > 3
type Offer = Positive where self.points <= 12
type Book { best: Bid }
fn merge(previous: Bid, offered: Offer) -> Bid {
  if !(offered.points <= previous.points) { offered with { token: previous.token } } else { previous }
}
event {
  Submit { bid: Offer }
  Check { candidate: Option<Offer> }
  Stop
}
states v1 { Open(Book) terminal Done }
machine Ledger {
  init() => enter Open(Book { best: Bid { points: 0, bidder_id: "", token: 41 } })
  state Open(b) {
    on Submit(e) => stay Open(b with { best: merge(b.best, e.bid) })
    on Check(e) => stay Open(b)
    on Stop => enter Done
  }
}`;

async function trial(t,source) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true});
  const p=await enforcedProgram(gamma,file);
  const report=JSON.parse(JSON.stringify(await eventRules(gamma,file,plan.digest,dir,{direct:true})));
  assert.equal(report.status,"analyzed",report.error);
  const coverage=countEvents(plan,p,{eventRules:report});
  const rows=checkedRules(report,plan.digest,{direct:true});
  function checked(event,n) {
    const row=rows.find(r=>r.event===event);
    assert.equal(coverage.rows.find(x=>x.event===event).status,"complete");
    assert.equal(row.targets,n);
    assert.deepEqual(new Set(row.examples.map(x=>x.target.part)),new Set(Array.from({length:n},(_,i)=>i)));
    rerunProof(row,dir,[...Array(n).fill("sat"),"unsat"]);
    return row;
  }
  return {plan,p,report,checked};
}

test("conditional copies distinguish strict orders, ties, crossed sources and partial replacements",async t=>{
  const updates={SetOpener:"opener",SetFeature:"feature",SetCloser:"closer"};
  const timing=s=>[s.seconds,s.intro,s.outro].join(",");
  let baseline;
  for (const {source,id} of programs(radio)) {
    if (!["original","m02","m03","m05","m08","m16"].includes(id)) continue;
    const {checked,report}=await trial(t,source);
    if (id==="original") {
      const publish=report.rows.find(x=>x.event==="Publish");
      assert.equal(publish.complete,true);
      const find=tag=>publish.examples.find(x=>x.state.tag===tag);
      const {inputs,prior}=find("Published");
      assert.deepEqual(inputs.slice(1,-1).map(i=>i.event.kind).sort(),Object.keys(updates).sort());
      for (const key of Object.values(updates)) {
        assert.ok(prior.value[key].revision>0);
        assert.equal(prior.value[key].revision,inputs.at(-1).event.payload[key]);
      }
      assert.ok(find("Editing"));
    }
    const text=[];
    for (const [event,key] of Object.entries(updates)) {
      const row=checked(event,id==="m03"?7:id==="m16"?4:3);
      const from=id==="m02" && key==="closer"?"feature":key;
      const lines=branches(event,row.claim).join("\n");
      text.push(lines);
      assert.ok(lines.includes("next."+key+" = "));
      assert.ok(lines.includes("saved."+from+".revision"));
      if (id==="m03") assert.ok(lines.includes("saved."+key+" matches input.sheet on seconds, intro, outro"));
      if (id==="m08") assert.match(lines,/input.sheet.revision ≥ saved/);
      if (id==="m16") assert.ok(lines.includes("outro = saved."+key+".outro"));
      const orders=new Set();
      let lost=false,partial=false;
      for (const {inputs,prior,state} of row.examples) {
        const incoming=inputs.at(-1).event.payload.sheet, saved=prior.value[from];
        const order=Math.sign(incoming.revision-saved.revision);
        orders.add(order);
        if (!order && id!=="m03") assert.notEqual(timing(saved),timing(incoming));
        let next=order>0 || id==="m08" && !order ? incoming : saved;
        if (id==="m03" && saved.revision && timing(saved)===timing(incoming)) {
          next=saved;
          lost ||= order>0;
        }
        if (id==="m16" && saved.revision) {
          next={...next,outro:saved.outro};
          partial ||= order>0 && saved.outro!==incoming.outro;
        }
        if (from!==key && order<=0) assert.notDeepEqual(saved,prior.value[key]);
        assert.deepEqual(state.value,{...prior.value,[key]:next});
      }
      assert.deepEqual(orders,new Set([-1,0,1]));
      assert.equal(lost,id==="m03");
      assert.equal(partial,id==="m16");
    }
    if (id==="original") baseline=text;
    if (id==="m05") assert.deepEqual(text,baseline);
  }
});

test("parent predicates guard only present payloads and stay out of the primitive domain",async t=>{
  const {file}=fixture(t,ledger);
  const plan=inductionPlan(gamma,file);
  const h=plan.handlers.find(x=>x.event==="Check");
  const active=h.vars["input.candidate.#isSome"], n=h.vars["input.candidate.#Some.points"];
  const ask=(present,points)=>"(push 1)\n(assert (= "+active+" "+present+"))\n(assert (= "+n+" "+points+"))\n"+
    "(check-sat)\n(pop 1)\n";
  const input=plan.smt+"(assert "+h.domain+")\n"+ask(true,0)+"(assert "+h.valid+")\n"+
    ask(false,0)+ask(true,3)+ask(true,4)+ask(true,12)+ask(true,13);
  const result=execFileSync("z3",["-in"],{input,encoding:"utf8"});
  assert.deepEqual(result.trim().split(/\s+/),["sat","sat","unsat","sat","sat","unsat"]);
});

test("negation, renamed wire fields, retained members and the full input shape matter",async t=>{
  const {plan,p,report,checked}=await trial(t,ledger);
  const row=checked("Submit",3),h=plan.handlers.find(h=>h.event===row.event);
  assert.match(branches(row.event,row.claim).join("\n"),/input.bid with \{ token = saved.best.token \}/);
  for (const {prior,state,inputs} of row.examples) {
    const b=inputs.at(-1).event.payload.bid;
    assert.notEqual(b.bidderId,prior.value.best.bidderId);
    const next=b.points>prior.value.best.points?b:prior.value.best;
    assert.deepEqual(state.value.best,{...next,token:41});
  }
  for (const change of [
    c=>c.calculation.cases.pop(),
    c=>c.calculation.record.tree.no.overrides.pop(),
    c=>c.calculation.record.tree.yes.from="input.bid",
    c=>c.values.pop()
  ]) {
    const cells=structuredClone(row.claim.cells);
    change(cells[0]);
    assert.throws(()=>proveCases(plan,h,cells),/record|assignment|conflicting/);
  }
  const changed=structuredClone(h);
  changed.routes[0].updates["saved.best.token"]=h.vars["input.bid.token"];
  assert.throws(()=>proveCases(plan,changed,row.claim.cells),/conflicting/);
  row.examples.pop();
  assert.ok(!checkedRules(report,plan.digest,{direct:true}).some(x=>x.event===row.event));
  // A missing input leaf need not hide the individual scalar equations.
  // It must prevent an assertion about copying the whole input record.
  p.layout.events.Submit[1].bid=["record",{...p.layout.types.Bid[1],extra:"Nat"}];
  const [cell]=eventRule(plan,p,h).claim.cells;
  assert.equal(cell.calculation,undefined);
  assert.equal(cell.values.length,3);
});

test("a storage change to just the retained field withdraws the event rules",async t=>{
  const {file}=fixture(t,ledger);
  const proto=SqliteGammaStore.prototype, original=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args){
    original.apply(this,args);
    changed+=this.db.prepare("UPDATE envelopes SET state_json=json_set(state_json,'$.value.best.token',99) "+
      "WHERE json_extract(state_json,'$.value.best.points')>0").run().changes;
  });
  const {digest}=inductionPlan(gamma,file);
  const report=await eventRules(gamma,file,digest,undefined,{direct:true});
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRules(report,digest,{direct:true}),[]);
});

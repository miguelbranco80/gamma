import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { inductionChanges } from "../../compiler/bin/model/induction-text.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");

function setup(t, text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-nested-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,text);
  writeFileSync(join(dir,"protocol.gamma"),stripped("04-bench/exp4-payments/protocol.gamma"));
  const proof = sourceFacts(gamma,file);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.evaluation.status,"analyzed",proof.evaluation.error);
  return {file,proof,sites:proof.evaluation.sites,
    replay:() => expressionReplay(gamma,file,proof)};
}

const eq = (a,b) => ({a,op:"==",b});
const matches = (facts,a,b) => facts.some(f => f.a === a && f.op === "==" && f.b === b);
const writer = stripped("04-bench/exp4-payments/writer.gamma");

test("Writer must receive a matching operation and posting before completing", async t => {
  const {file,proof,sites} = setup(t,writer);
  assert.equal(sites.find(s => s.label === "condition").status,"proved");
  const plan = inductionPlan(gamma,file,proof.digest);
  const h = plan.handlers.find(h => h.event === "Storage.watch::Confirmed");
  assert.equal(h.shape["saved.head.payment.operation"],"String");
  assert.equal(h.slots["saved.tail.#Some.payment.operation"],"String");
  const rules = p => p.prerequisites.find(r => r.event === h.event && r.target === "Complete").facts;
  const names = ["operation","payee","currency","gross","fee","net"];
  for (const event of ["Storage.write::Submitted","Storage.write::TimedOut","Storage.write::UncertainCrash","Storage.watch::TimedOut"]) {
    const facts = proof.outgoing.rows.find(s => s.operation === "Storage.watch" && s.event === event).facts;
    for (const field of names) assert.ok(matches(facts,"sent.item.payment." + field,"saved.head.payment." + field));
  }
  const operation = "saved.head.payment.operation";
  assert.ok(matches(rules(proof),"input.operation",operation));
  assert.ok(matches(rules(proof),"input.posting","saved.head.posting"));
  assert.ok(matches(rules(proof),"saved.tail.#isSome",false));

  const changed = setup(t,writer.replace("item.payment.operation","item.payment.payee"));
  assert.ok(matches(rules(changed.proof),"input.operation","saved.head.payment.payee"));
  assert.deepEqual(inductionChanges(proof,changed.proof).filter(c => c.kind === "prerequisite").map(c => c.fact),
    [eq("input.operation",operation)]);

  // The compiled decision accepts a different operation after this
  // one-line edit. This test models one reply independently of the adapter.
  const payment = { operation:"invoice-8", payee:"Ada", currency:"CHF", gross:500, fee:5, net:495 };
  const head = { payment, posting:"posted" };
  const frame = { tag:"Watching",value:{head,tail:{tag:"None"}} };
  for (const [entry,expected] of [[file,payment.operation],[changed.file,payment.payee]]) {
    const {bindings:{writerMachine:m}} = await compile(gamma,entry);
    for (const operation of ["invoice-8","Ada","other"]) for (const posting of ["posted","prior"]) {
      const event = {kind:h.event,attemptId:2,claimGen:1,payload:{operation,posting,entry:"e"}};
      const step = m.step(frame,event,() => 3,0,{batch:"one"});
      const finish = operation === expected && posting === head.posting;
      assert.equal(step.nextState.tag,finish ? "Complete" : "Watching");
      assert.equal(step.transfers.length,finish ? 1 : 0);
    }
  }
});

const answer = `module Destination
version 1
type Fine = Int where self > 0
type Answer = Recorded(Fine) | Skipped
fn store(n: Int) -> Answer { Recorded(n) }
states v1 { terminal Done(Answer) }
machine Destination(n: Int) {
  init() => enter Done(store(n))
}`;

test("a helper’s known named variant checks its active payload and eager arguments",async t => {
  const drain = setup(t,stripped("04-bench/exp2-payout/tests/fixtures/drain.gamma"));
  assert.equal(drain.sites.find(s => s.label === "Draining.target").status,"proved");
  assert.deepEqual(drain.proof.gaps,[]);
  assert.deepEqual(drain.proof.states.filter(s=>s.excluded).map(s=>s.tag),["Cancelled"]);
  assert.equal(setup(t,answer.replace("Destination(n: Int)","Destination(n: Fine)")).sites[0].status,"proved");
  const invalid = setup(t,answer);
  assert.equal(invalid.sites[0].status,"open");
  const rejected = (await invalid.replay()).firstFailure;
  assert.equal(rejected.name,"RefinementError");
  assert.ok(rejected.trace[0].init.n <= 0);
  const skipped = answer.replace("Recorded(n)","Skipped");
  assert.equal(setup(t,skipped).sites[0].status,"proved");
  const eager = setup(t,skipped.replace("store(n))","store(n + 1))"));
  const overflow = (await eager.replay()).firstFailure;
  assert.equal(overflow.name,"ArithmeticError");
  assert.equal(overflow.trace[0].init.n,Number.MAX_SAFE_INTEGER);
  const choice = answer.replace("Recorded(n)", "if n > 0 { Recorded(n) } else { Skipped }");
  assert.equal(setup(t,choice).sites[0].status,"proved");
  const changed = setup(t,choice.replace("n > 0","n >= 0"));
  assert.equal((await changed.replay()).firstFailure.trace[0].init.n,0);
  const direct = setup(t,answer.replace("Done(store(n))","Done(Recorded(n))"));
  assert.equal(direct.sites[0].status,"open");
  assert.equal((await direct.replay()).firstFailure.name,"RefinementError");
});

test("a missing fifth projection cannot erase a failing arithmetic expression", t => {
  const source = `module Path
version 1
type A { leaf: Int }
type B { a: A }
type C { b: B }
type D { c: C }
type E { d: D }
states v1 { terminal End(Int) }
machine Path(input: E) {
  init() => enter End(input.d.c.b.a.leaf + 1)
}`;
  assert.equal(setup(t,source).sites[0].status,"unsupported");
  const present = source.replace("input: E","input: D").replace("input.d.c.","input.c.");
  assert.equal(setup(t,present).sites[0].status,"open");
});

const stock = `module Verify
version 1
type Item { card_id: String, trays: Int, ready: Bool }
fn matches(a: Item, b: Item) -> Bool { a == b }
states v1 { terminal End(Int) }
machine Verify(old: Item, next: Item) {
  init() => {
    if matches(old, next) && old.trays != 0 { enter End(17 / next.trays) }
    else { enter End(0) }
  }
}`;

test("a total helper compares every validated field before division",async t=>{
  const end = ({sites})=>sites.find(s=>s.label==="End").status;
  for (const body of ["a == b","!(a != b)","b == a && a.card_id != \"\""]) {
    const checked = setup(t,stock.replace("a == b",body));
    assert.equal(end(checked),"proved");
    assert.ok(!checked.proof.gaps.some(x=>x.includes("Either test result")));
  }
  const skipped = setup(t,stock.replace("a == b","a.card_id == b.card_id && a.ready == b.ready"));
  assert.equal(end(skipped),"open");
  const failure = (await skipped.replay()).firstFailure;
  assert.equal(failure.name,"ArithmeticError");
  const {old,next} = failure.trace[0].init;
  assert.equal(old.cardId,next.cardId);
  assert.equal(old.ready,next.ready);
  assert.notEqual(old.trays,0);
  assert.equal(next.trays,0);

  // Equal projected fields cannot establish anything about the list.
  const list = setup(t,stock.replace("ready: Bool","ready: Bool, notes: List<String>"));
  assert.equal(list.sites.find(s=>s.label==="condition").status,"unsupported");
  assert.equal(end(list),"open");
});

test("record comparison cannot remove an eager check on an unused parameter",async t=>{
  const eager = setup(t,stock.replace("fn matches","type Fine = Int where self > 0\nfn matches")
    .replace("b: Item)","b: Item, unused: Fine)").replace("(old, next)","(old, next, next.trays)"));
  assert.equal(eager.sites.find(s=>s.label==="condition").status,"open");
  const failure = (await eager.replay()).firstFailure;
  assert.equal(failure.name,"RefinementError");
  assert.ok(failure.trace[0].init.next.trays<=0);
});

test("opening the locker requires agreement on the declared slot in both routes",t=>{
  const text = stripped("04-bench/auto-holdout/field/pickup/app.gamma");
  const {proof} = setup(t,text);
  const routes = proof.prerequisites.filter(r=>r.target==="Opened");
  assert.equal(routes.length,2);
  for (const {facts} of routes) for (const field of ["lease","station","bay","parcel"])
    assert.ok(matches(facts,"input.slot."+field,"saved."+field),JSON.stringify(facts));
});

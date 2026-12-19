import assert from "node:assert/strict";
import { test } from "node:test";
import { attempts } from "../../compiler/bin/core/graph.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { questions } from "../../compiler/bin/core/questions.mjs";
import { executable, replay, budget } from "../../compiler/bin/core/replay.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { fixture, gamma } from "./choice-cases.mjs";
import { counts, rack, broken, lots, kiln, decisions } from "./core-cases.mjs";

async function run(t,source,event,limits) {
  const { file } = fixture(t,source);
  const plan = inductionPlan(gamma,file,undefined,{events:true});
  const { model } = prove(attempts(plan));
  const p = await executable(gamma,file,plan);
  const q = questions(model).find(q => q.event === event);
  return replay(p,model,q,x => x.result === "failed" && x.history.at(-1).input.event.kind === event,limits);
}

function division(outcome) {
  assert.ok(outcome.observed,JSON.stringify(outcome));
  assert.equal(outcome.observed.error.name,"ArithmeticError");
  assert.match(outcome.observed.error.message,/division by zero/);
  assert.equal(outcome.observed.reopened,true);
  assert.equal(outcome.observed.history.at(-1).rolledBack,true);
  return outcome.observed;
}

test("all twelve faulty loops fail with actual accepted launch and caller values", async t => {
  for (const condition of counts) for (const [i,pair] of broken.entries()) {
    const { history } = division(await run(t,rack(condition,...pair),"Show"));
    const { lots } = history[0].input.init;
    assert.ok(lots >= 4009 && lots <= 8771);
    if (!i) assert.equal(lots,4009);
    if (i) {
      const next = history.find(x => x.input.event?.kind === "Next");
      assert.ok(next.input.event.payload >= 4009 && next.input.event.payload <= 8771);
      if (i === 1) assert.equal(next.input.event.payload,4009);
    }
  }
});

test("one query reaches the late worker in every faulty kiln and the due timer survives", async t => {
  for (const [divisor,stay,safe] of decisions) if (!safe) for (const i of lots.keys()) {
    const report = await run(t,kiln(i,divisor,stay),"Empty");
    const { history,timers,commands } = division(report);
    assert.equal(report.stats.queries,1);
    assert.deepEqual(history[0].input,{atMs:0,init:{batch:4009}});
    assert.equal(history.length,2);
    const at = 31 * 86400000;
    assert.equal(history[1].input.atMs,at);
    assert.equal(history[1].input.event.payload.at,at);
    assert.deepEqual(timers,[{timerId:history[1].input.event.timerId,name:"Empty",due:at,status:"Active"}]);
    assert.deepEqual(commands.map(x=>x.kind),["Yard.collect"]);
  }
});

test("an insufficient search budget supplies no evidence of safety",async t => {
  const result = await run(t,rack(counts[0],...broken[1]),"Show",{...budget,steps:2});
  assert.equal(result.observed,undefined);
  assert.equal(result.stats.replays,0);
  assert.ok(result.stats.queries);
});

test("a failed reply can roll back while its sibling is still inside the adapter",async t=>{
  for (const numbers of [[0,31],[31,0]]) {
    const source = `module Work
version 1
external Lab { send readonly sample(divisor: Int, timeout: Duration) -> Measured(Int) | TimedOut }
states v1 { Measuring terminal Done(Int) }
machine Work() uses Lab {
  init() => {
    send Lab.sample(${numbers[0]}, timeout: 1s)
    send Lab.sample(${numbers[1]}, timeout: 1s)
    enter Measuring
  }
  state Measuring {
    on Lab.sample::Measured(n) => enter Done(62 / n)
    on Lab.sample::TimedOut => stay Measuring
  }
}
contract { enforce original on Lab.sample::Measured(x,n) => n == x }`;
    const r = division(await run(t,source,"Lab.sample::Measured",{...budget,cuts:true}));
    const failed = r.history.at(-1).input.event;
    assert.equal(failed.payload,0);
    assert.equal(failed.attemptId,numbers.indexOf(0)+1);
    assert.equal(failed.claimGen,1);
    assert.deepEqual(r.commands.map(c=>c.payload.divisor),numbers);
    assert.deepEqual(r.transport.calls.map(c=>c.attemptId),[1,2]);
    assert.deepEqual(r.transport.rows.map(c=>c.status),["Dispatched","Dispatched"]);
    assert.equal(r.checkpoints.length,1);
    assert.equal(r.state.tag,"Measuring");
  }
});

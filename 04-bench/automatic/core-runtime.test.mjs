import assert from "node:assert/strict";
import { test } from "node:test";
import { attempts, product } from "../../compiler/bin/core/graph.mjs";
import { z3 } from "../../compiler/bin/core/proof.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { pending } from "../../compiler/bin/core/world.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const machine = `module Station
version 1
event { Reopen }
external Air { send readonly probe(timeout: Duration) -> Read | TimedOut }
states v1 { Ready terminal Done }
machine Station() uses Air {
  init() => {
    send Air.probe(timeout: 1s)
    send Air.probe(timeout: 1s)
    enter Ready
  }
  state Ready after 1s => Bell {
    on Air.probe::Read => stay Ready
    on Air.probe::TimedOut => { send Air.probe(timeout: 2s) stay Ready }
    on Bell => stay Ready
    on Reopen => enter Ready
  }
}`;

test("reply, stay, same-state entry and timer consumption share a runtime relation", t => {
  const file = fixture(t,machine).file;
  const graph = attempts(inductionPlan(gamma,file,undefined,{events:true}));
  const model = product(graph);
  const live = pending("Air.probe"), armed = "@armed";
  const step = trigger => model.steps.find(s=>s.h.event===trigger);
  function check(event, n, active, next, armedAfter) {
    const { pre, post, guard } = step(event);
    const test = `(and ${guard} (= ${pre[live]} ${n}) (= ${pre[armed]} ${active}))`;
    const goal = `(and (= ${post[live]} ${next ?? 0}) (= ${post[armed]} ${armedAfter}))`;
    const answer = z3(model.header+`(assert ${test})(check-sat)(assert (not ${goal}))(check-sat)`);
    assert.equal(answer,next === null ? "unsat\nunsat" : "sat\nunsat",event);
  }
  check(null,0,false,2,true);
  check("Air.probe::Read",2,true,1,true);
  check("Air.probe::Read",1,true,0,true);
  check("Air.probe::Read",0,true,null,true);
  check("Air.probe::TimedOut",1,true,1,true);
  check("Bell",2,true,2,false);
  check("Bell",2,false,null,false);
  check("Reopen",2,false,0,true);
  assert.throws(()=>product(graph,{registers:{[live]:{type:"Int",initial:"4"}}}),/overwrote/);
  assert.throws(()=>product(graph,{registers:{},move:()=>({updates:{[armed]:"true"}})}),/Invalid observer/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { cycles,compareCuts } from "../../compiler/bin/core/cycles.mjs";
import { turns } from "../../compiler/bin/core/routes.mjs";
import { render } from "../../compiler/bin/core/tla.mjs";
import { checkModel,interpret,temporal } from "../../compiler/bin/core/temporal.mjs";
import { gamma,fixture } from "./choice-cases.mjs";

const path = name=>join(import.meta.dirname,"..",name);
function program(file,peer,opts) {
  const u = structural(gamma,file,opts);
  prepare(u,peer && structural(gamma,peer));
  certify(u);
  return u;
}
const claim = (r,k)=>r.results.find(p=>p.key === k);
const cycle = p=>p.trace.slice(p.loop);

test("Payout progress distinguishes possible regression from a steadily advancing clock",async()=>{
  const u = program(path("exp2-payout/payout.gamma"),null,{policy:path("exp2-payout/payout.policy")});
  await bind(gamma,u);
  const normal = await temporal(u);
  const forward = await temporal(u,undefined,{ordered:true});
  assert.equal(forward.projection.digest,normal.projection.digest);
  assert.equal(forward.results.length,5);
  for (const name of ["approval","settling"]) {
    const id = "Live_"+name+"_eventually_finishes";
    assert.equal(claim(normal,id).status,"counterexample");
    assert.ok(cycle(claim(normal,id)).some(s=>s.next === "Regress"));
    const ordered = claim(forward,id);
    assert.equal(ordered.status,"holds");
    assert.ok(ordered.pending > 0);
  }
  for (const id of ["Live_checking_eventually_progresses","Live_draining_eventually_finishes","termination"]) {
    const c = claim(forward,id);
    assert.equal(c.status,"counterexample");
    assert.ok(cycle(c).some(s=>s.state === "Draining" && /::(TimedOut|UncertainCrash)$/.test(s.event)));
  }
  assert.ok(u.report.questions.filter(q=>q.kind === "liveness").every(q=>q.status === "open"));
  const drain = forward.cycles.find(x=>x.claims.includes("Live_draining_eventually_finishes"));
  assert.equal(drain.status,"replayed",drain.reason);
  assert.equal(drain.state,"Draining");
  assert.equal(drain.count,3);
  assert.equal(drain.reboots,0);
  assert.equal(normal.cycles.find(x=>x.claims.includes("Live_approval_eventually_finishes")).status,"skipped");
});

test("the checked graph and temporal answers agree for two different local services",async t=>{
  for (const [file,peer,label] of [["exp4-payments/writer","exp4-payments/payout-v2","find_receipt"],
    ["exp5-publish/indexer","exp5-publish/publish","check_write"]]) {
    const u = program(path(file+".gamma"),path(peer+".gamma"));
    const {dir} = fixture(t,"");
    const v = program(path(peer+".gamma"),path(file+".gamma"));
    await bind(gamma,u);
    await bind(gamma,v);
    const result = await temporal(u,dir,{peer:v});
    const read = name=>readFileSync(join(dir,"temporal",name),"utf8");
    assert.equal(hash(read("table.json")),result.projection.digest);
    assert.equal(hash(read("Core.tla")),result.module.digest);
    const graph = read("Graph.dot");
    assert.equal(hash(graph),result.graph.digest);
    const scheduleGraph = schedule(JSON.parse(read("table.json")));
    const live = claim(result,"Live_"+label);
    assert.equal(live.status,"holds");
    assert.ok(live.active > 0);
    assert.equal(live.graph.initial,2);
    const finish = claim(result,"termination");
    assert.equal(finish.status,"counterexample");
    assert.ok(cycle(finish).every(s=>s.online && s.tickets > 0));
    const [repetition] = result.cycles;
    assert.equal(repetition.status,"replayed",repetition.reason);
    assert.equal(repetition.waiting,1);
    assert.equal(repetition.count,3);
    const archive = read(repetition.file);
    assert.equal(hash(archive),repetition.digest);
    const {guide,evidence} = JSON.parse(archive);
    assert.deepEqual(guide,turns(scheduleGraph,finish,3).guide);
    const run = evidence.observed;
    assert.equal(run.reopened,true);
    assert.equal(guide.length,repetition.period*3+repetition.prefix);
    assert.equal(evidence.published,0);
    compareCuts(u,scheduleGraph,guide,run);
    run.checkpoints[1].tickets++;
    assert.throws(()=>compareCuts(u,scheduleGraph,guide,run),/outstanding tickets at decision 2/);
    run.checkpoints[1].tickets--;
    run.checkpoints[0].pending = [];
    assert.throws(()=>compareCuts(u,scheduleGraph,guide,run),/live requests at decision 1/);
    assert.equal((await cycles(u,v,scheduleGraph,[finish],undefined,{limit:0}))[0].status,"skipped");
    const log = read(finish.output.file);
    assert.equal(hash(log),finish.output.digest);
    assert.throws(()=>interpret(scheduleGraph,finish,log.replace("complete state space","subset"),13,graph),/Incomplete/);
    assert.throws(()=>interpret(scheduleGraph,finish,log,13,graph.replace('label="Claim"','label="Jump"')),
      /Unexpected TLC action/);
    if (label === "find_receipt") {
      // Corrupt independent parts of the emitted TLA+, leaving the Gamma
      // source, finite table and expected transition graph unchanged.
      const source = render(scheduleGraph.table);
      assert.throws(()=>checkModel(scheduleGraph,source.replace("op \\in Reads","op \\in {}")),
        /Missing TLC action/);
      assert.throws(()=>checkModel(scheduleGraph,source.replace("WF_vars(Claim)","TRUE")),
        /Temporal verdict disagreement/);
    }
  }
});

test("a fair host cannot manufacture a caller or activate an unreachable trigger",async t=>{
  const u = program(fixture(t,`module Quiet
version 1
event { Go }
states v1 { Waiting Never terminal Done }
machine Quiet() {
  init() => enter Waiting
  state Waiting { on Go => enter Done }
  state Never { on Go => enter Done }
}
contract {
  liveness finish: always (in Waiting ~> in Done)
  liveness unreachable: always (in Never ~> in Done)
}`).file);
  const result = await temporal(u);
  const wait = claim(result,"Live_finish");
  assert.equal(wait.status,"counterexample");
  assert.ok(cycle(wait).every(s=>s.state === "Waiting"));
  const vacuous = claim(result,"Live_unreachable");
  assert.equal(vacuous.status,"vacuous");
  assert.equal(vacuous.active,0);
});

test("a hidden increasing counter makes a locally possible model cycle impossible to repeat",async t=>{
  const u = program(fixture(t,`module Count
version 1
states v1 { Busy(Nat) terminal Finished }
machine Count() {
  init() => enter Busy(0)
  state Busy(n) after 1s => Next {
    on Next => if n < 2 { enter Busy(n + 1) } else { enter Finished }
  }
}
contract {
  liveness done: always (in Busy ~> in Finished)
}`).file);
  await bind(gamma,u);
  const result = await temporal(u,undefined,{ordered:true});
  assert.equal(claim(result,"Live_done").status,"counterexample");
  const [loop] = result.cycles;
  assert.equal(loop.count,3);
  assert.equal(loop.period,1);
  assert.equal(loop.status,"unresolved");
  assert.ok(!loop.digest);
});

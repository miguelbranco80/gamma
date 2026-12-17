import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { prefixLimits, proposals } from "../../compiler/bin/model/source-prefix.mjs";
import { inputsFor } from "../../compiler/bin/model/source-inputs.mjs";
import { scriptedRun } from "../../compiler/bin/model/scripted-run.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const file = resolve(import.meta.dirname,"../exp6-first-use/appointments/main.gamma");
const plan = inductionPlan(gamma,file);
function paths(event,at,options = {}) {
  const h = plan.handlers.find(x => x.event === event);
  const goal = at === undefined ? "true" : "(= " + h.vars.now + " " + at + ")";
  const result = { explored:{ assignments:0 } };
  return [...proposals(plan,[{ h,goal }],result,new Set(),{ ...prefixLimits,...options })]
    .map(x => x.steps.map(s => s.fields.now));
}

test("prefixes default to zero and bound absolute time separately from elapsed time", () => {
  assert.deepEqual(paths("Expired"),[[0,3000]]);
  const options = { startMs:40000, elapsedMs:3000 };
  assert.deepEqual(paths("Expired",43000,options),[[40000,43000]]);
  assert.deepEqual(paths("Expired",43000,{ ...options,elapsedMs:2999 }),[]);
  assert.deepEqual(paths("Expired",43000,{ ...options,maxClockMs:42999 }),[]);
  assert.deepEqual(paths("Expired",43000,{ ...options,startMs:"symbolic",maxClockMs:43000 }),[[40000,43000]]);
  assert.deepEqual(paths(null,12345,{ startMs:"symbolic",maxClockMs:12344 }),[]);
  assert.deepEqual(paths(null,Number.MAX_SAFE_INTEGER,{ startMs:"symbolic" }),[[Number.MAX_SAFE_INTEGER]]);
  for (const startMs of [0.1,-1,"100",Number.MAX_SAFE_INTEGER+1])
    assert.throws(() => paths(null,undefined,{ startMs }),/clock bounds/);
});

test("the selected start reaches SQLite, with a separate opt-in for replay", async () => {
  const p = await program(gamma,file);
  const [[startMs]] = paths(null,12345,{ startMs:"symbolic" });
  const [input] = inputsFor(p,{ event:null,fields:{ now:startMs } },undefined,new Set());
  assert.equal(input.atMs,12345);
  await assert.rejects(scriptedRun(p,run => run.step(input)),/simulated clock/);
  await scriptedRun(p,async run => {
    await run.step(input);
    assert.equal(run.state().value,15345);
    assert.equal(run.wake().dueAtMs,15345);
  },{ startMs });
});

test("an optional example cannot erase a satisfiable path or invent one", () => {
  const h=plan.handlers.find(x=>x.event===null);
  const trial=(goal,prefer)=>{
    const result={explored:{assignments:0}};
    return [...proposals(plan,[{h,goal,prefer}],result,new Set(),
      {...prefixLimits,bytes:100000,startMs:"symbolic",maxClockMs:14})];
  };
  const clock="(= "+h.vars.now+" 11)";
  assert.equal(trial("true",clock)[0].steps[0].fields.now,11);
  assert.deepEqual(trial(clock,"false"),trial(clock));
  assert.deepEqual(trial(clock,"(and "+"true ".repeat(20000)+")"),trial(clock));
  assert.deepEqual(trial("false",clock),[]);
});

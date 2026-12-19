// Recreate a committed standalone sample with the generated runner.
// Each restart image is an SQLite backup, never a synthetic state.
// The original run supplies the inputs and an independent checkpoint
// sequence. A pump may commit several decisions for one input.
import { join } from "node:path";
import { requireThat,same } from "../model/load.mjs";
import { outboxJournal } from "./outbox.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { committedHistory } from "./history.mjs";
import { snapshot } from "./replay.mjs";
import { capture } from "./saved.mjs";
import { account,workerLog } from "./transport.mjs";

function arrivals(run) {
  requireThat(run.reopened && run.result === "committed","Need a reopened committed sample");
  const history = committedHistory(run);
  if (!run.actions) {
    requireThat(!history.some(h=>h.replay || h.queued),"Missing actual queue arrivals");
    return {inputs:history.filter(h=>!h.automatic).map(h=>h.input),expected:run.checkpoints};
  }

  // Every notification inside a transaction sees its final SQLite
  // publication. The earlier trace also has provisional decisions.
  const expected = [], inputs = [];
  let cursor = -1;
  for (const {input,steps,position} of run.actions) {
    inputs.push(input);
    requireThat(steps.length && position>=0 && position<history.length,"Missing transaction");
    for (const s of steps) {
      if (!s.deferred) cursor++;
      const h = history[cursor];
      requireThat(h?.state === s.state && (s.deferred || !!h.replay === (s.phase === "Replay") &&
        s.event === (h.input.event?.kind ?? "init")),"Different transaction order");
      expected.push(run.checkpoints[position]);
    }
    requireThat(cursor === position,"Different publication point");
  }
  requireThat(cursor+1 === history.length,"Missing queued decision");
  return {inputs,expected};
}

export const recordedActions = run=>arrivals(run).inputs;

export async function checkpoints(dir,p,run) {
  const {inputs,expected} = arrivals(run);
  requireThat(inputs[0]?.init,"Missing launch input");
  const {record,cuts} = capture(dir);
  const seen = [];
  const witness = {outbox:outboxJournal(),dbPath:join(dir,"old.db"),states:[],reboots:[],
    afterCommit:store=>seen.push(snapshot(store))};
  await scriptedRun(p,async driver=>{
    let now = inputs[0].atMs;
    for (const [i,input] of inputs.entries()) {
      const {event,atMs} = input;
      const from = driver.claims.length, calls = driver.calls.length, emits = driver.emits.length;
      if (event?.attemptId && !event.kind.endsWith("::Expired")) {
        // Hold every sibling inside the adapter. No reply is invented
        // here. The next step must use this same durable generation.
        requireThat(input.claimAtMs === undefined,"An explicit handoff clock needs its own cut");
        await driver.claim([event]);
        const claimed = driver.claims.slice(from);
        if (claimed.length) await record(driver,{now,after:i,phase:"claimed",claimed});
      }
      const before = seen.length;
      const {steps,delivered} = await driver.step(input);
      requireThat(same(delivered,input.init ? {init:input.init} : {event}),"Changed old input");
      requireThat(steps.length && steps.length === seen.length-before,"Missing old commit");
      for (let k=before;k<seen.length;k++) requireThat(same(seen[k],expected[k]),
        "Different old checkpoint "+(k+1));
      now = atMs;
      await record(driver,{now,after:i+1,phase:"committed",boot:witness.reboots.length+1,
        input,steps,emits:driver.emits.slice(emits),
        claims:driver.claims.slice(from),calls:driver.calls.slice(calls)});
      if (run.actions) {
        const original = run.actions[i], {inbox,consumed} = cuts.at(-1).image;
        const byId = (a,b)=>a.event_id<b.event_id ? -1 : a.event_id>b.event_id ? 1 : 0;
        requireThat(same(steps,original.steps) && same(inbox,original.inbox) &&
          same(consumed,original.consumed.toSorted(byId)),"Different old queue or delivery");
      }
    }
    const transport = workerLog(driver.store,driver);
    requireThat(same(seen,expected) && same(transport,run.transport) &&
      same(witness.reboots,run.reboots),"Different original decisions or adapter history");
    account({...run,transport},p.layout);
  },{witness,startMs:inputs[0].atMs});
  return cuts;
}

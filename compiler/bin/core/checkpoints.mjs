// Recreate a committed standalone sample with the generated runner.
// Each restart image is an SQLite backup, never a synthetic state.
// The original run supplies the inputs and an independent checkpoint
// sequence. A pump may commit several decisions for one input.
import { join } from "node:path";
import { requireThat,same } from "../model/load.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { committedHistory } from "./history.mjs";
import { snapshot } from "./replay.mjs";
import { capture } from "./saved.mjs";
import { account,workerLog } from "./transport.mjs";

export function recordedActions(run) {
  requireThat(run.reopened && run.result === "committed","Need a reopened committed sample");
  return committedHistory(run).filter(h=>!h.automatic).map(h=>h.input);
}

export async function checkpoints(dir,p,run) {
  const inputs = recordedActions(run);
  requireThat(inputs[0]?.init,"Missing launch input");
  const {record,cuts} = capture(dir);
  const seen = [];
  const witness = {dbPath:join(dir,"old.db"),states:[],reboots:[],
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
      for (let k=before;k<seen.length;k++) requireThat(same(seen[k],run.checkpoints[k]),
        "Different old checkpoint "+(k+1));
      now = atMs;
      await record(driver,{now,after:i+1,phase:"committed",boot:witness.reboots.length+1,
        input,steps,emits:driver.emits.slice(emits),
        claims:driver.claims.slice(from),calls:driver.calls.slice(calls)});
    }
    const transport = workerLog(driver.store,driver);
    requireThat(same(seen,run.checkpoints) && same(transport,run.transport) &&
      same(witness.reboots,run.reboots),"Different original decisions or adapter history");
    account({...run,transport},p.layout);
  },{witness,startMs:inputs[0].atMs});
  return cuts;
}

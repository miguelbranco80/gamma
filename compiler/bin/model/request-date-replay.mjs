// Compare a prompt handoff and a worker paused after the same claim.
// A tag on the resulting state alone is never evidence of Expired.
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { inputsFor, valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";

const value = (cmd,key) => key.split(".").slice(1).reduce((v,k) => v[wireKey(k)],cmd.payload);
const fieldSeen = ({ row,field }) => row.samples.some(s => s.first === field);
const get = (run,id) => run.store.db.prepare("SELECT * FROM outbox WHERE instance_id='sample' AND attempt_id=?").get(id);

function materialize(p,steps,result,gaps) {
  const path = [];
  let frame;
  for (const step of steps) {
    if ((frame?.state.tag ?? null) !== step.from) return;
    let advanced = false;
    for (const input of inputsFor(p,step,frame,gaps)) {
      if (!valid(p,input)) continue;
      if (result.explored.decisions >= result.bounds.decisions) return;
      result.explored.decisions++;
      let next;
      try { next = decision(p,frame,input); }
      catch (e) { gaps.add(e.name); continue; }
      if (!next.frame || next.steps.length !== 1 || next.frame.deferred.length ||
          (step.to && step.to !== next.frame.state.tag)) continue;
      path.push({ input,...next });
      frame = next.frame;
      advanced = true;
      break;
    }
    if (!advanced) return;
  }
  return path;
}

export async function runAt(p,path,command,atMs,trace) {
  const last = path.at(-1), queued = last.input.atMs;
  const { kind,attemptId,safeUntilMs } = command;
  const witness = { states:[] };
  // Use the unchanged runner for the immediate control.
  const pause = atMs === queued ? undefined : { attemptId,untilMs:atMs };
  return scriptedRun(p,async run => {
    for (const step of path.slice(0,-1)) {
      const delivered = await commitStep(run,step);
      trace?.push({atMs:step.input.atMs,...delivered});
      requireThat(same(run.state(),step.frame.state),"Different prefix state");
    }
    const index = run.trace.length;
    const { delivered,steps } = await run.step(last.input);
    trace?.push({atMs:queued,...delivered});
    requireThat(same(steps[0],last.steps[0]) && same(witness.states[index],last.frame.state),
      "Different issuing decision");
    const trigger = delivered.event;
    if (trigger?.timerId) {
      const alarm = run.store.db.prepare("SELECT * FROM timers WHERE timer_id=?").get(trigger.timerId);
      requireThat(alarm?.name === trigger.kind && alarm.status === "Fired" && alarm.due_at_ms === trigger.payload.at,
        "Different firing");
    }
    if (trigger?.attemptId) {
      const old = get(run,trigger.attemptId);
      requireThat(old.status === "Settled" && old.claim_gen === trigger.claimGen &&
        old.kind === trigger.kind.split("::")[0],"Different issuing reply");
    }
    // A pump firing a timer can immediately claim its output. Other
    // steps typically leave it pending until the next pump.
    if (get(run,attemptId)?.status === "Pending") await run.pumpAt(queued);
    const row = get(run,attemptId);
    const claims = run.claims.filter(c=>c.attemptId === attemptId);
    const calls = run.calls.filter(c=>c.attemptId === attemptId);
    const expected = { ...command,instanceId:"sample",claimGen:1 };
    const later = run.trace.slice(index+1);
    const expired = atMs >= safeUntilMs;
    const clock = pause ? pause.claimedAtMs : queued;
    const recorded = clock === queued && same(claims,[expected]) && row?.kind === kind &&
      row.claim_gen === 1 && row.boot_id === run.store.bootId &&
      row.lease_until_ms === queued + run.store.leaseDurationMs && row.safe_until_ms === safeUntilMs &&
      row.readonly === Number(command.readonly) && row.timeout_ms === command.timeoutMs &&
      same(JSON.parse(row.payload_json),command.payload);
    const correct = expired ? row?.status === "Settled" && !calls.length && later.length === 1 &&
      later[0].phase === "Step" && later[0].event === kind+"::Expired" && later[0].atMs === atMs :
      row?.status === "Dispatched" && run.store.ownsClaim(expected) && !later.length &&
      same(calls,[{ ...expected,atMs,boot:1 }]);
    if (!recorded || !correct) return { disagreement:{ command,queued,atMs,row,claims,calls,later } };
    return { atMs,claimedAtMs:clock,claimGen:row.claim_gen,leaseUntilMs:row.lease_until_ms,
      status:expired ? "expired" : "adapter",state:run.state().tag };
  },{ pause,witness,startMs:path[0].input.atMs });
}

async function confirm(p,path,row,result,gaps) {
  const last = path.at(-1), sends = last.queued[0];
  if (sends.length !== 1 || last.frame.pending.length !== 1 || last.frame.timers.length ||
      sends[0].kind !== row.operation) return;
  const cmd = sends[0], queued = last.input.atMs;
  const dates = Object.fromEntries(row.fields.map(k=>[k,value(cmd,k)]));
  const values = Object.values(dates);
  const cutoff = cmd.safeUntilMs;
  if (![cutoff,...values].every(Number.isSafeInteger)) return;
  const minimum = Math.min(...values), maximum = Math.max(...values);
  const first = row.fields.filter(k => dates[k] === minimum);
  if (first.length !== 1 || fieldSeen({ row,field:first[0] }) || minimum <= queued) return;
  const times = [...new Set([queued,...[minimum,maximum,cutoff].flatMap(t=>[t-1,t,t+1])])]
    .filter(t => t >= queued && t <= result.bounds.elapsedMs).sort((a,b)=>a-b);
  if (!times.includes(minimum) || !times.includes(maximum)) { gaps.add("request date clock"); return; }
  const sample = { first:first[0],dates,command:cmd,queued,trace:path.map(s=>s.input),points:[] };
  for (const time of times) {
    if (result.explored.runs >= result.bounds.runs) return;
    result.explored.runs++;
    const actual = await runAt(p,path,cmd,time);
    if (actual.disagreement) { result.disagreement = actual.disagreement; return; }
    sample.points.push(actual);
  }
  for (const label of row.conditional) {
    const expected = label === "minimum" ? minimum : label === "maximum" ? maximum : dates[label];
    if (expected !== cutoff) { result.disagreement = { label,expected,sample }; return; }
  }
  row.samples.push(sample);
}

export async function sampleDates(compiler,file,plan,goals,result,gaps) {
  const probe = await enforcedProgram(compiler,file);
  requireThat(probe.info.digest === plan.digest,"Build changed during request date analysis");
  if (probe.machine.local) { gaps.add("local peer needed"); return; }
  const p = await enforcedProgram(compiler,file,probe);
  result.program = p.info;
  const { bounds,explored } = result;
  // Two different replies may both supply fields to one request. Try
  // their data-bearing paths before spending the prefix budget on loops.
  const rank = h => !h.event ? 0 : h.event.includes("::") &&
    Object.keys(h.shape).some(k => k === "input" || k.startsWith("input.")) ? 1 : 2;
  const search = { ...plan,handlers:plan.handlers.toSorted((a,b) => rank(a)-rank(b)) };
  for (const { steps,target } of proposals(search,goals,result,gaps,bounds)) {
    if (fieldSeen(target)) continue;
    const path = materialize(p,steps,result,gaps);
    if (path) {
      try { await confirm(p,path,target.row,result,gaps); }
      catch (e) { gaps.add(e.message.slice(0,140)); }
    }
    if (result.disagreement || goals.every(g=>fieldSeen(g.target))) return;
    if (explored.runs >= bounds.runs || explored.decisions >= bounds.decisions) {
      gaps.add("request date replay budget"); return;
    }
  }
}

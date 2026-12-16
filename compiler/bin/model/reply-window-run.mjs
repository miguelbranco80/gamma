// Each point starts from an independently rebuilt SQLite checkpoint.
// The same timer generation and live call must be present in every run.
import { commitStep, decision } from "./guided-replay.mjs";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";

const saved = (s,key) => key.split(".").slice(1).reduce((v,k) => v[wireKey(k)],s.value);
const timer = (run,id) => run.store.db.prepare("SELECT * FROM timers WHERE timer_id=?").get(id);
const attempt = (run,id) => run.store.db.prepare("SELECT * FROM outbox WHERE instance_id='sample' AND attempt_id=?").get(id);

function matches(row,cmd) {
  return row && row.kind === cmd.kind && row.attempt_id === cmd.attemptId && row.timeout_ms === cmd.timeoutMs &&
    row.readonly === Number(cmd.readonly) && row.safe_until_ms === (cmd.safeUntilMs ?? null) &&
    same(JSON.parse(row.payload_json),cmd.payload);
}

function effect(row,state) {
  if (row.kind === "tag") return state.tag;
  const value = saved(state,row.field);
  if (row.kind === "bool") return String(value);
  requireThat(["Some","None"].includes(value?.tag),"Missing optional field");
  return value.tag === "Some" ? "filled" : "empty";
}

function checkpoint(run,frame,event,cmd,alarm) {
  const id = event.attemptId;
  const call = run.calls.find(c => c.attemptId === id);
  const claim = run.claims.find(c => c.attemptId === id);
  const expected = { ...cmd,instanceId:"sample",claimGen:event.claimGen,safeUntilMs:cmd.safeUntilMs ?? null };
  const db = attempt(run,id);
  requireThat(same(claim,expected) && call && same(call,{ ...expected,atMs:call.atMs }) &&
    run.store.ownsClaim(claim) && matches(db,cmd) && db.status === "Dispatched" &&
    db.claim_gen === claim.claimGen,"Different live SQLite request");
  const t = timer(run,alarm.timerId);
  requireThat(t?.status === "Active" && t.name === alarm.name && t.due_at_ms === alarm.dueAtMs,
    "Different stored alarm");
  const state = run.state();
  requireThat(same(state,frame.state),"Different state at handoff");
  const rows = ["envelopes","outbox","timers","deferred_inbox","consumed_events"]
    .map(t => run.store.db.prepare("SELECT * FROM " + t + " ORDER BY rowid").all());
  return { call,state,alarm,rowsDigest:hash(JSON.stringify(rows)) };
}

async function one(p,seed,row,claimAt,atMs,alarmFirst) {
  const { path,event,cmd,due } = seed;
  return scriptedRun(p,async run => {
    let frame;
    async function step(input) {
      // In the decision model the sole active timer has index one. SQLite
      // can have retired older generations with the same name.
      const proposed = input.event?.timerId ? { ...input,event:{ ...input.event,timerId:1 } } : input;
      const next = decision(p,frame,proposed);
      requireThat(next.frame && next.steps.length === 1 && !next.steps[0].deferred,
        "Need a single committing decision");
      await commitStep(run,{ input,steps:next.steps });
      frame = next.frame;
      requireThat(same(run.state(),frame.state),"Different committed state");
    }
    for (const input of path) await step(input);
    if (claimAt > frame.now && !run.calls.some(c => c.attemptId === cmd.attemptId))
      requireThat(!(await run.pumpAt(claimAt)).length,"An alarm or expiry intervened before handoff");
    await run.claim([event]);
    const active = run.store.findDueTimers("sample",Number.MAX_SAFE_INTEGER);
    const alarm = active[0];
    requireThat(active.length === 1 && alarm.name === row.timer && alarm.dueAtMs === due &&
      saved(run.state(),row.date) === due,"Different active timer or saved instant");
    const start = checkpoint(run,seed.frame,event,cmd,alarm);
    const fire = { atMs:Math.max(due,atMs),event:{ kind:alarm.name,timerId:alarm.timerId,payload:{ at:due } } };
    const reply = { atMs,event };
    let outcome;
    async function pump() {
      if (timer(run,alarm.timerId)?.status === "Cancelled") {
        requireThat(!alarmFirst,"Timer retired before the order comparison");
        return;
      }
      await step(fire);
      requireThat(timer(run,alarm.timerId)?.status === "Fired","The original alarm did not fire");
    }
    if (alarmFirst) await pump();
    const retired = attempt(run,cmd.attemptId)?.status === "Cancelled";
    if (retired) {
      requireThat(alarmFirst && !(await run.step(reply)).steps.length &&
        attempt(run,cmd.attemptId).status === "Cancelled","Late reply was not retired");
    } else {
      await step(reply);
      if (!alarmFirst) outcome = effect(row,run.state());
    }
    if (!alarmFirst) await pump();
    const retiredRow = attempt(run,cmd.attemptId);
    requireThat(matches(retiredRow,cmd) && retiredRow.claim_gen === event.claimGen &&
      retiredRow.status === (retired ? "Cancelled" : "Settled"),"Different retired request");
    const live = run.store.db.prepare("SELECT * FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY attempt_id").all();
    requireThat(live.length === frame.pending.length &&
      frame.pending.every((c,i) => matches(live[i],c)),"Different queued work");
    const state = run.state();
    const views = Object.fromEntries(Object.entries(p.views).map(([name,f]) => [name,f(state)]));
    return { start,outcome,result:{ to:state.tag,views,reply:retired ? "retired" : "settled",
      alarm:timer(run,alarm.timerId).status,requests:live.map(c=>c.kind) } };
  });
}

export async function confirmWindow(p,seed,row,result) {
  const { frame,event,path } = seed;
  const cmd = frame.pending.find(c => c.attemptId === event.attemptId);
  const due = frame.timers[0]?.due;
  if (!cmd || frame.state.tag !== row.state || frame.timers.length !== 1 ||
      frame.timers[0].name !== row.timer || saved(frame.state,row.date) !== due ||
      (row.field && effect(row,frame.state) !== row.labels[0])) return;
  const center = due + row.offset;
  const dates = [...new Set([due,center].flatMap(d => [d-1,d,d+1]))].sort((a,b) => a-b);
  const end = dates.at(-1), claimAt = Math.max(frame.now,end-cmd.timeoutMs+1);
  requireThat(Number.isSafeInteger(end) && end <= result.bounds.elapsedMs &&
    claimAt <= dates[0] && claimAt < due,"A single live claim cannot cover the three times");
  const sample = { path,event,points:[] };
  for (const atMs of dates) {
    const when = atMs < center ? "before" : atMs > center ? "after" : "at";
    const trial = async first => {
      requireThat(result.explored.runs < result.bounds.runs,"Reply window replay budget");
      result.explored.runs++;
      const run = await one(p,{ ...seed,cmd,due },row,claimAt,atMs,first);
      sample.start ??= run.start;
      requireThat(same(sample.start,run.start),"Different starting SQLite checkpoint");
      return run;
    };
    const direct = await trial(false);
    const point = { atMs,when,outcome:direct.outcome,replyFirst:direct.result };
    if (point.outcome !== row.zones[when]) {
      result.disagreement = { event,atMs,when,expected:row.zones[when],actual:point.outcome };
      return;
    }
    if (atMs >= due) point.alarmFirst = (await trial(true)).result;
    sample.points.push(point);
  }
  return sample;
}

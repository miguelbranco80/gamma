// A fixed snapshot on the verifier's controlled clock. Read the tables
// without the runtime's work predicates. The driver, not the runner's
// reservation registry, supplies the calls still held by its adapter.
import { hash,requireThat,same } from "../model/load.mjs";

function read(store,id,phase,held) {
  const {db,bootId} = store;
  const at = store.nowMs();
  requireThat(!db.isTransaction,"Wake observation during transaction");
  const {ver:version,is_terminal} = db.prepare("SELECT ver,is_terminal FROM envelopes WHERE id=?").get(id);
  const timers = db.prepare("SELECT timer_id AS timerId, name, due_at_ms AS due, status "+
    "FROM timers WHERE instance_id=? ORDER BY timer_id").all(id).map(t=>({...t}));
  const commands = db.prepare("SELECT attempt_id AS attemptId, claim_gen AS claimGen, status, kind, "+
    "readonly, boot_id, lease_until_ms AS lease FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id)
    .map(({readonly,boot_id,...row})=>({...row,readonly:!!readonly,local:boot_id === bootId}));
  const reservations = held.filter(c=>c.instanceId === id).map(c=>[c.attemptId,c.claimGen]);
  const cut = {phase,id,version,at,terminal:is_terminal === 1,timers,commands,reservations};
  try {
    cut.wake = store.deriveWake(id);
    cut.recovery = store.findAbandonedDispatched(id,at);
    cut.due = store.findDueTimers(id,at);
  } catch (e) { cut.error = e.message; }
  return cut;
}

export function wakeProbe() {
  const samples = new Map();
  function sample(store,id,phase,held=[]) {
    if (!samples.has(id)) samples.set(id,[]);
    samples.get(id).push(read(store,id,phase,held));
  }
  function reopen(store,id="sample") {
    sample(store,id,"reopen");
    return samples.get(id);
  }
  return {sample,reopen};
}

// Independently enumerate every candidate. At a tie between two future
// deadlines the timer supplies the reason. At the present instant the
// three pump phases take priority over the ages of their oldest jobs.
export function eligibility(cut) {
  const {id,at,commands,timers,reservations} = cut;
  const recovery = [], due = [], deadlines = [];
  let pending = 0, held = 0;
  for (const c of commands) {
    const {attemptId,claimGen,kind,readonly,status,lease,local} = c;
    if (status === "Pending") pending++;
    if (status !== "Dispatched") continue;
    requireThat(Number.isSafeInteger(lease),"Missing lease");
    if (local && reservations.some(([a,g])=>a === attemptId && g === claimGen)) held++;
    else if (!local || lease <= at) recovery.push({instanceId:id,attemptId,claimGen,kind,readonly});
    else deadlines.push({dueAtMs:lease,timerName:"outbox_lease",lease:true});
  }
  for (const timer of timers) if (timer.status === "Active") {
    const {timerId,name,due:dueAtMs} = timer;
    if (dueAtMs <= at) due.push({timerId,instanceId:id,name,dueAtMs});
    else deadlines.push({timerId,timerName:name,dueAtMs});
  }
  const byTime = (a,b)=>a.dueAtMs-b.dueAtMs || Number(!!a.lease)-Number(!!b.lease) ||
    (a.timerId ?? 0)-(b.timerId ?? 0);
  due.sort(byTime);
  const first = deadlines.sort(byTime)[0];
  const reason = recovery.length ? "abandoned_dispatched" : due.length ? "due_timer:"+due[0].name :
    pending ? "pending_outbox" : null;
  const wake = reason ? {kind:"RunnableNow",reason} :
    first ? {kind:"DueAt",dueAtMs:first.dueAtMs,timerName:first.timerName} : {kind:"Blocked"};
  return {wake,recovery,due,pending,held};
}

export function checkWake(cut) {
  const expected = eligibility(cut);
  const when = " at "+cut.phase+" revision "+cut.version;
  requireThat(!cut.error && same(expected.wake,cut.wake),"Different wake advice"+when);
  requireThat(same(expected.recovery,cut.recovery),"Different recoverable claims"+when);
  requireThat(same(expected.due,cut.due),"Different due timers"+when);
  return expected;
}

export function checkWakes(trace,run) {
  const {wakes,transport:{id,rows,calls},checkpoints} = run;
  const end = checkpoints.at(-1), last = wakes?.at(-1);
  requireThat(last?.phase === "reopen" && wakes.length >= 2 && !last.reservations.length &&
    last.version === end.current.version && same(last.timers,end.timers) &&
    same(last.commands.map(({attemptId,claimGen,status})=>({attemptId,claimGen,status})),rows),
    "Missing or different reopened wake inputs");
  const stored = cut=>({version:cut.version,terminal:cut.terminal,timers:cut.timers,
    commands:cut.commands.map(({local,...row})=>row)});
  requireThat(same(stored(wakes.at(-2)),stored(last)) && !last.commands.some(c=>c.local),
    "Reopening changed work or retained the old boot");
  const counts = {RunnableNow:0,DueAt:0,Blocked:0};
  let held = 0, recovered = 0, timers = 0, previous = 0;
  for (const cut of wakes) {
    requireThat(cut.id === id && cut.version >= previous && cut.version <= last.version &&
      cut.reservations.every(([a,g])=>calls.some(c=>c.instanceId === id && c.attemptId === a && c.claimGen === g)),
      "Different instance, revision or adapter reservation at wake");
    const expected = checkWake(cut);
    counts[cut.wake.kind]++;
    held += expected.held;
    recovered += expected.recovery.length;
    timers += expected.due.length;
    previous = cut.version;
  }
  if (run.reopenedWake) requireThat(same(run.reopenedWake,last.wake),"Different wake after reopen");
  return {trace,cuts:wakes.length,counts,held,recovered,timers,digest:hash(JSON.stringify(wakes))};
}

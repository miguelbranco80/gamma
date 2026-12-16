// One ordinary store and one recovery owner. The two caller pumps overlap.
// Only the real local queue can start the Writer or resume either ticket.
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { hash, requireThat, same } from "./load.mjs";
import { dispatchAudit } from "./recovery-dispatch.mjs";
import { contains, Unsupported } from "./recover-local.mjs";

export function fingerprint(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  return hash(JSON.stringify(tables.map(({ name }) =>
    [name, db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all()])));
}

// Check even requests whose replies do not settle a ticket. A mistaken
// lookup of the previous item can be hidden by a later successful retry.
// Restrict this sample to a whole head and, if both occur, the exact tail.
function attribution(callers, slot, claim) {
  const args = Object.values(claim.payload);
  const { id, wait } = callers[slot], other = callers[1-slot];
  const heads = args.filter(x => contains(x, wait.subject));
  const tails = args.filter(x => contains(x, other.wait.subject));
  const both = slot === 0 && tails.length === 1 && same(tails[0], { tag: "Some", value: other.wait.subject });
  if (heads.length !== 1 || !same(heads[0], wait.subject) || (tails.length && !both)) {
    const error = new Unsupported("Cannot attribute " + claim.kind + " to the current queue head");
    error.observed = { claim, slot, caller: id, outstanding: wait.subject, other: other.wait.subject,
      carriesSubject: heads.length > 0, carriesOther: tails.length > 0 };
    throw error;
  }
  return { kind: claim.kind, attemptId: claim.attemptId, readonly: claim.readonly, callers: both ? [id, other.id] : [id] };
}

export async function probeBatch(p, plan, dbPath, hit, restart) {
  const { batch, callers, steps } = plan;
  const routes = [];
  const trace = [...(restart?.trace ?? [])];
  const audit = dispatchAudit(restart, undefined, () => 0);
  const task = audit.observe(p).machine, writer = audit.observe(p.writer).machine;
  let round, seen, overlap = 0, stale;
  const store = new SqliteGammaStore({
    dbPath, bootId: restart ? "second" : "first", nowMs: () => 0, onTraceError: audit.failed,
    onTrace({ instanceId, eventKind, stateTag, nowMs, deferred }) {
      const step = { instanceId, event: eventKind, state: stateTag, deferred };
      audit.committed(instanceId === batch ? writer : task, instanceId, nowMs, step, db);
      trace.push(step);
    },
  });
  const { db } = store;
  const image = () => fingerprint(db);
  const after = restart?.cut === "committed";
  const start = restart ? restart.index + Number(after) : 1;
  let answered = restart ? restart.slot + Number(after) : 0;

  function checkRows(count, assigned = true) {
    const rows = db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
    requireThat(rows.length === 2 && callers.every(({ id, wait, path, answer }, i) => {
      const r = rows[i];
      return r.seq === i + 1 && r.caller === id && r.operation === wait.operation &&
        r.attempt_id === wait.attemptId && r.wait_tag === path.at(-1).frame.state.tag &&
        same(JSON.parse(r.subject_json), wait.subject) && r.batch === (assigned ? batch : null) &&
        (i < count ? r.answer_json !== null && same(JSON.parse(r.answer_json), answer) : r.answer_json === null);
    }), "Two-ticket queue, ownership or recorded answer changed");
  }
  function check(index) {
    audit.check(db);
    requireThat(!audit.changedBody(), "Stored request differs from the generated decision");
    checkRows(answered);
    for (const [i, c] of callers.entries()) {
      const target = i < answered ? c.frame : c.path.at(-1).frame;
      requireThat(same(store.getState(c.id), { version: c.path.length + Number(i < answered),
        schemaVer: task.version, state: target.state }) && same(store.getContext(c.id), target.context),
        "Caller state or version changed on the wrong ticket");
    }
    const { frame } = steps[index];
    requireThat(same(store.getState(batch), { version: index + 1, schemaVer: writer.version, state: frame.state }) &&
      same(store.getContext(batch), frame.context) &&
      same(store.listActiveInstanceIds(writer.name), answered < 2 ? [batch] : []),
      "Writer state disagrees with the number of delivered replies");
  }
  function checkpoint(cut) {
    if (!hit) return;
    const { index, slot, claim, before } = round;
    requireThat(db.isTransaction === (cut !== "committed"), "Wrong transaction boundary");
    const staged = image();
    hit({ cut, slot, index, claim, image: cut === "committed" ? staged : before,
      staged, trace: trace.slice(), saved: { settled: audit.settlements() } });
  }
  function verify(subject, evidence) {
    const c = callers[answered];
    requireThat(round?.slot === answered && !round.verified && round.claim?.instanceId === batch &&
      same(subject, c.wait.subject) && same(evidence, c.answer) && same(evidence, round.reply.value),
      "Expected this read answer for the outstanding head");
    checkRows(answered);
    round.verified = true;
    checkpoint("verifying");
    return true;
  }
  const observed = { ...task, step(...args) {
    const result = task.step(...args);
    if (args[1].kind === p.local.reply) {
      const c = callers[answered];
      requireThat(round?.verified && !round.resumed && same(args[1].payload, c.answer) &&
        same(args[4], c.frame.context) && same(result.nextState, c.frame.state),
        "Wrong ticket, answer or result on caller resumption");
      checkRows(answered + 1);
      round.resumed = true;
      checkpoint("resuming");
    }
    return result;
  } };

  function duplicate() {
    const { claim, index } = restart, { reply } = steps[index];
    const before = image();
    const { accepted, duplicate } = worker.dispatch(batch, { kind: claim.kind + "::" + reply.tag,
      attemptId: claim.attemptId, claimGen: claim.claimGen, payload: reply.value });
    requireThat(!accepted && duplicate && before === image(), "Old generation changed the batch after reboot");
    stale = true;
  }
  function effects(claim) {
    const { instanceId: id } = claim;
    const expected = seen.get(id);
    requireThat(expected && !expected.claim && store.ownsClaim(claim), "Repeated or stale adapter claim");
    expected.claim = claim;
    audit.check(db, claim);
    requireThat(same(claim, expected.request), "Adapter claim differs from the scheduled command");
    requireThat(!audit.changedBody(), "Stored command changed before adapter handoff");
    if (id === batch) {
      checkRows(answered);
      routes.push(attribution(callers, answered, claim));
      if (claim.claimGen > 1) duplicate();
      round.before = image();
    } else if (seen.size === 2 && [...seen.values()].every(c => c.claim && store.ownsClaim(c.claim))) overlap++;
    return structuredClone(expected.reply);
  }
  const adapter = { execSend: effects, execEmit() { throw Error("Unexpected notification"); } };
  const caller = createRunner(observed, store, adapter);
  const worker = createRunner(writer, store, adapter);
  function attempt(path, id, index, reclaim = false) {
    const [cmd] = path[index-1].frame.pending;
    const { slot, reply } = path[index];
    const request = { ...cmd, instanceId: id, safeUntilMs: cmd.safeUntilMs ?? null, claimGen: reclaim ? 2 : 1 };
    return { index, slot, request, reply };
  }
  function matches({ claim, reply }, step) {
    return claim && step?.instanceId === claim.instanceId && !step.deferred &&
      step.event === claim.kind + "::" + reply.tag && step.replyTo?.attemptId === claim.attemptId &&
      step.replyTo.claimGen === claim.claimGen && same(step.answer, reply.value);
  }
  try {
    if (restart) requireThat(image() === restart.image, "Unexpected SQLite rows after process death");
    const link = store.linkWriter(observed, writer, verify);
    if (!restart) {
      for (const { id, path } of callers)
        requireThat(caller.create(id, path[0].input.init).accepted, "Expected a fresh caller");
      for (let i = 1; i < callers[0].path.length; i++) {
        seen = new Map(callers.map(c => [c.id, attempt(c.path, c.id, i)]));
        const prior = trace.length;
        const stats = await Promise.all(callers.map(c => caller.pump(c.id)));
        requireThat(overlap === i && stats.every(r => r.intentsDispatched === 1 && !r.abandonedRecovered &&
          !r.timersFired && !r.intentsExpired), "Two live caller claims did not overlap");
        const committed = trace.slice(prior);
        requireThat(committed.length === 2 && callers.every(c =>
          matches(seen.get(c.id), committed.find(s => s.instanceId === c.id))), "Changed caller reply");
      }
      checkRows(0, false);
      requireThat(link.flush() === batch, "Expected one shared batch in FIFO order");
    }
    check(start - 1);
    const original = image();
    requireThat((!restart || restart.image === original) && link.flush() === null && image() === original,
      "Rebinding or a second flush changed the assigned batch");
    if (restart) {
      const { attemptId, claimGen, kind } = restart.claim;
      const abandoned = store.findAbandonedDispatched(batch, 0);
      requireThat(same(abandoned, after ? [] : [{ instanceId: batch, attemptId, claimGen, kind, readonly: true }]),
        "Expected only the interrupted read to be recoverable");
    }
    if (after) duplicate();
    for (let i = start; i < steps.length; i++) {
      const reclaim = !after && i === restart?.index;
      round = attempt(steps, batch, i, reclaim);
      seen = new Map([[batch, round]]);
      const prior = trace.length;
      const stats = await worker.pump(batch);
      const local = round.slot !== undefined;
      requireThat(round.claim && stats.abandonedRecovered === Number(reclaim) && stats.intentsDispatched === 1 &&
        !stats.timersFired && !stats.intentsExpired && trace.length === prior + 1 + Number(local) &&
        matches(round, trace.at(-1)), "Expected a single matching Writer settlement");
      if (local) {
        requireThat(round.verified && round.resumed && trace[prior].instanceId === callers[answered].id &&
          trace[prior].event === p.local.reply, "Expected one nested commit on the original ticket");
        answered++;
      }
      check(i);
      if (local) checkpoint("committed");
    }
    requireThat(answered === 2 && (!restart || stale) && !store.listActiveInstanceIds(task.name).length &&
      !db.prepare("SELECT 1 FROM outbox WHERE status <> 'Settled'").get(),
      "Incomplete batch or missing stale reply check");
    return { overlap, stale, trace, routes, tickets: callers.map(c => ({ id: c.id, ...store.getState(c.id) })) };
  } finally { store.close(); }
}

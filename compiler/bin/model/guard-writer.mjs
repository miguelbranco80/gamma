// A Writer gets its arguments only from SQLite. Keep the original caller
// fixed across releases. Never insert a queue row, issue a predicted
// command directly or manufacture the nested caller event.
import { statSync } from "node:fs";
import { starts } from "./decision-model.mjs";
import { checkLoss } from "./guard-evidence.mjs";
import { option, requireThat, same } from "./load.mjs";
import { contains } from "./recover-local.mjs";
import { ordinary, replay } from "./recurrence-store.mjs";
import { answers, load } from "./recovery.mjs";
import { queuedWriter, writerPlans } from "./writer-exchanges.mjs";

const limits = { arguments: 4, decisions: 512, fields: 32, writerReplies: 8, elapsedMs: 0,
  depth: 8, paths: 48, checkpoints: 12 };
const active = (rows, id) => rows.filter(r => r.batch === id && r.answer_json === null);

function prefix(rows, id) {
  const waiting = active(rows, id);
  requireThat(waiting.length === 1 || waiting.length === 2, "Expected one or two assigned callers");
  const [head, tail] = waiting.map(r => JSON.parse(r.subject_json));
  return { operation: waiting[0].operation, head, tail: option(tail) };
}

export async function writeAssignment(found, dbPath, claimed) {
  const { p, first, second, path } = found.run;
  const saved = await replay(p, first, { path, checkpoint: { dbPath, claimed } }, second);
  if (dbPath !== ":memory:")
    requireThat(!statSync(dbPath + "-wal", { throwIfNoEntry: false })?.size, "Unflushed Writer checkpoint");
  requireThat(saved.id === found.context.batch && saved.now === found.at &&
    same(prefix(saved.rows, saved.id), found.queue) && (!found.prefix || same(found.prefix, saved.trace)),
    "Changed Writer assignment or prefix");
  return saved.trace;
}

export async function writerCallers(compiler, file, digest, gaps, deadline, peer) {
  const previous = await load(compiler, file, false, peer);
  requireThat(previous.local?.writer.compiled === digest, "Writer changed during caller selection");
  const p = await ordinary(compiler, previous);
  for (const gap of previous.gaps) gaps.add(gap);
  const stats = { decisions: 0, guarded: 0, rejected: 0 };
  const { step, children } = writerPlans(p, limits, stats, gaps);
  const waiting = [], todo = [];
  for (const init of starts([p], limits)) {
    const path = step(p, [], init);
    if (path) todo.push(path);
  }
  for (let i = 0; i < Math.min(todo.length, limits.paths) && performance.now() < deadline; i++) {
    const path = todo[i], { frame } = path.at(-1);
    if (frame.waiting && !frame.pending.length) {
      if (!waiting.length) { waiting.push(path); continue; }
      if (p.key && waiting[0][0].input.init[p.key] === path[0].input.init[p.key]) continue;
      // Distinct ticket IDs can still enqueue identical subjects. Prefer
      // different values so a stale send after an advance is observable.
      waiting[1] ??= path;
      if (!same(waiting[0].at(-1).frame.waiting.subject, frame.waiting.subject)) {
        waiting[1] = path;
        break;
      }
    } else if (path.length < limits.depth) {
      // Prefer a direct echo over an unrelated sample en route to the
      // queue. The previous caller still validates the complete prefix.
      const replies = [...children(p, path)];
      const echo = next => Number(contains(frame.pending[0].payload, next.at(-1).reply?.value));
      todo.push(...replies.sort((a, b) => echo(b) - echo(a)));
    }
  }
  return { p, waiting, step, children, stats, limits };
}

export async function assignments(compiler, file, pair, report, targets, gaps, deadline, peer) {
  requireThat(same(pair[0].machine.local, pair[1].machine.local), "Writer changed during caller selection");
  const { p, waiting, step, children } = await writerCallers(compiler, file, pair[0].info.digest, gaps, deadline, peer);
  for (const entry of pair) entry.replayCaller = p.machine;
  report.local = p.local;
  report.scope += " Same generated caller on both copies. A synthetic verifier accepts only an exact echo of the external reply on its original queued subject.";
  report.bounds = { ...report.bounds, writer: limits };
  const samples = [], seen = new Set(), recorded = new Set();
  const [first, other] = waiting;
  requireThat(first, "No old caller reached local assignment");
  for (const second of other ? [undefined, other] : [undefined]) {
    try {
      const { queue, input } = await replay(p, first, undefined, second);
      const tail = second && { operation: queue.operation, head: queue.tail.value, tail: option() };
      const writer = queuedWriter(p.writer, queue, tail);
      const initial = step(writer, [], input);
      if (!initial) continue;
      const paths = [initial];
      for (let i = 0; i < Math.min(paths.length, limits.paths); i++) {
        if (performance.now() >= deadline || samples.length >= limits.checkpoints) { gaps.add("Writer budget"); break; }
        const path = paths[i], { frame } = path.at(-1), [cmd] = frame.pending;
        if (frame.pending.length !== 1 || (cmd.safeUntilMs != null && cmd.safeUntilMs <= frame.now)) continue;
        const moved = path.some(s => s.resume);
        const assigned = moved ? tail : queue;
        const key = JSON.stringify([!!second, moved, frame.state, cmd.kind, cmd.payload]);
        if (seen.has(key)) continue;
        seen.add(key);
        const owner = { machine: p.machine, context: (moved ? second : first).at(-1).frame.context };
        const routes = targets.filter(t => t.operation === cmd.kind);
        if (routes.length) {
          const command = { ...cmd, status: "Pending", claimGen: 0, safeUntilMs: cmd.safeUntilMs ?? null };
          const sample = { run: { p, first, second, path, owner }, context: frame.context, queue: assigned, command, at: frame.now };
          // Keep room for the second caller and the change of queue
          // head. Preserve variants that expose a different restriction.
          const rejected = routes.map(t => !!rejection(pair, t, sample));
          const group = JSON.stringify([!!second, moved, frame.state.tag, cmd.kind, rejected]);
          if (!recorded.has(group)) {
            sample.prefix = await writeAssignment(sample, ":memory:", false);
            samples.push(sample);
            recorded.add(group);
          }
        }
        if (path.length >= limits.depth) continue;
        const w = moved ? queuedWriter(p.writer, tail) : writer;
        paths.push(...children(w, path, assigned, owner, second && !moved ? first : undefined));
      }
    } catch (e) { gaps.add(e.message); }
  }
  report.assignments = samples.map(({ context, queue, command }) => ({ context, queue, command }));
  return samples;
}

// The solver's batch id and subject can be impossible. Ask both protocols
// again on the actual generated command, first with the original reply.
function rejection(pair, original, { context, queue, command }, result = original.reply === null ? undefined : original.lost.result) {
  try {
    return checkLoss(pair, original, { context, request: command.payload, queue, ...(result && { result }) });
  } catch { /* The difference did not reproduce on this assignment. */ }
}

export function assignedLoss(pair, original, samples, gaps) {
  requireThat(same(checkLoss(pair, original, original.lost), original.lost), "Changed original Writer rejection");
  const matching = samples.filter(s => s.command.kind === original.operation);
  for (const found of matching) {
    const lost = rejection(pair, original, found);
    if (lost) return { found, target: { ...original, lost, instance: found.context.batch } };
  }
  // An old rule can require an echo of this exact subject. A reply to
  // the solver's different request would already fail on the old copy.
  if (!original.reply) return;
  for (const found of matching) {
    const { run, command, context, queue } = found;
    let proposals;
    try { proposals = answers(run.p.writer, command, context, gaps, queue, run.owner); }
    catch (error) { gaps.add(error.message); continue; }
    for (const result of proposals) if (result.tag === original.reply) {
      const lost = rejection(pair, original, found, result);
      if (lost) return { found, target: { ...original, lost, instance: context.batch, sampledReply: true } };
    }
  }
}

// Match the verifier used by the independent Writer history search.
// No answer is supplied on a request-only trial or a rejected delivery.
export function linkAssignment(p, store, target, cmd) {
  const { instance, lost: { queue, result } } = target;
  const rows = () => store.db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
  const original = rows(), [first] = active(original, instance);
  requireThat(same(prefix(original, instance), queue), "Stored queue changed");
  const prior = store.getState(first.caller);
  let verified = false;
  store.linkWriter(p.replayCaller, p.machine, (subject, evidence) => {
    requireThat(!verified && result && same(subject, queue.head) && contains(cmd.payload, subject) &&
      same(evidence, result.value), "Local answer must echo the simulated reply on the original subject");
    verified = true;
    return true;
  });
  store.upgrade(p.replayCaller);
  return () => {
    const current = store.getState(first.caller);
    if (verified) {
      first.answer_json = JSON.stringify(result.value);
      requireThat(current.version === prior.version + 1, "The caller did not resume once");
    } else requireThat(same(current, prior), "Caller changed without an answer");
    requireThat(same(rows(), original), "Unexpected changes to local calls");
    return { id: first.caller, resumed: verified, state: current.state.tag };
  };
}

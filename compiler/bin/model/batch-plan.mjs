// Search for two distinct waiting tickets, then a direct external receipt
// for each in FIFO order. This is only a proposed schedule. Each execution
// must create both tickets, assign the batch and check both deliveries.
import { advance, starts } from "./decision-model.mjs";
import { same } from "./load.mjs";
import { replay } from "./recurrence-store.mjs";
import { answers, Unsupported } from "./recovery.mjs";
import { contains } from "./recover-local.mjs";
import { queuedWriter, writerPlans } from "./writer-exchanges.mjs";

export const bounds = { arguments: 16, decisions: 512, caller: 6, writer: 8,
  writerReplies: 12, fields: 32, elapsedMs: 0 };
export async function batchPlan(p) {
  const stats = { decisions: 0, guarded: 0, rejected: 0 };
  const gaps = new Set();
  const { step, children, candidate, reject } = writerPlans(p, bounds, stats, gaps);
  let timing;
  function plain(frame) {
    if (!frame || frame.deferred.length) return false;
    if (frame.timers.length || frame.pending.some(c => c.safeUntilMs != null && c.safeUntilMs <= frame.now)) {
      timing = "A timer or expired request is outside the two-caller schedule at time zero";
      return false;
    }
    return true;
  }
  const callers = [];
  // Prefer changes to multiple values, avoiding accidental equality
  // when the same sample is used for several arguments.
  const [seed, ...seeds] = starts([p], bounds);
  const rank = ({ init }) => Object.keys(init).filter(k => !same(seed.init[k], init[k])).length +
    new Set(Object.values(init)).size;
  for (const input of [seed, ...seeds.sort((a, b) => rank(b) - rank(a))]) {
    const id = p.key ? input.init[p.key] : "caller-" + (callers.length + 1);
    const [first] = callers;
    if (typeof id !== "string" || !id || id === first?.id) continue;
    const todo = [step(p, [], input)].filter(Boolean);
    for (const path of todo) {
      const { frame } = path.at(-1);
      if (!plain(frame)) continue;
      if (frame.waiting && !frame.pending.length && path.length > 1) {
        if (first && (path.length !== first.path.length ||
            same(first.wait.subject, frame.waiting.subject))) continue;
        callers.push({ id, path, wait: frame.waiting });
        break;
      }
      if (path.length < bounds.caller && !frame.waiting) {
        const options = [...children(p, path)];
        // Avoid using the caller ID as an approval and again as the
        // posting. A guard may instead require an exact echo.
        const scalar = options.find(c => typeof c.at(-1).reply.value === "string");
        if (scalar) {
          const reply = { tag: scalar.at(-1).reply.tag, value: "answer-" + callers.length + "-" + path.length };
          const distinct = candidate(p, path, undefined, undefined, reply);
          if (distinct) todo.push(distinct);
        }
        todo.push(...options);
      }
    }
    if (callers.length === 2) break;
  }
  if (callers.length !== 2) throw new Unsupported(timing ?? "No two distinct local waits at the same pump depth");
  const { queue, input } = await replay(p, callers[0].path, undefined, callers[1].path);
  const tail = { operation: queue.operation, head: queue.tail.value, tail: { tag: "None" } };
  const before = queuedWriter(p.writer, queue, tail), after = queuedWriter(p.writer, tail);
  const start = step(before, [], input);
  const pending = start ? [{ path: start, resumed: [] }] : [];
  for (const { path, resumed } of pending) {
    const { frame } = path.at(-1), [cmd] = frame.pending;
    if (path.length > bounds.writer || !plain(frame) || frame.pending.length !== 1) continue;
    const slot = resumed.length;
    const writer = slot ? after : before, remaining = slot ? tail : queue;
    const caller = callers[slot].path.at(-1).frame;
    const choices = answers(writer, cmd, frame.context, gaps, remaining, { machine: p.machine, context: caller.context });
    for (const reply of choices.slice(0, bounds.writerReplies)) {
      if (reply.tag === "TimedOut") continue;
      if (stats.decisions + 2 > bounds.decisions) throw new Unsupported("Two-caller decision budget exhausted");
      const event = { kind: cmd.kind + "::" + reply.tag, attemptId: cmd.attemptId,
        claimGen: 1, ...(reply.value !== undefined && { payload: reply.value }) };
      try {
        stats.decisions++;
        const next = advance(writer, frame, { atMs: 0, event });
        if (!plain(next.frame) || next.observation.emits.length) continue;
        const { transfers, done } = next.observation;
        const row = { frame: next.frame, reply };
        let delivered = resumed;
        if (transfers.length) {
          const [t] = transfers;
          // Reclaim only reads. An interrupted write may run an entirely
          // different recovery handler and needs a different schedule.
          if (!cmd.readonly || transfers.length !== 1 || t.kind !== "reply" ||
              !same(t.subject, remaining.head) || !same(t.value, reply.value) ||
              !contains(cmd.payload, t.subject) || contains(cmd.payload, callers[1-slot].wait.subject) ||
              (slot && same(t.value, resumed[0].answer))) continue;
          stats.decisions++;
          const r = advance(p, caller, { atMs: 0, event: { kind: p.local.reply, payload: t.value } });
          if (!plain(r.frame) || !r.observation.done || r.frame.pending.length ||
              (slot && same(r.frame.state, resumed[0].frame.state)) ||
              r.observation.transfers.length || r.observation.emits.length) continue;
          row.slot = slot;
          delivered = [...resumed, { answer: t.value, frame: r.frame }];
        }
        const steps = [...path, row];
        if (done && delivered.length === 2 && !next.frame.pending.length) {
          return { batch: input.init.batch, callers: callers.map((c, i) => ({ ...c, ...delivered[i] })),
            steps, stats };
        }
        if (!done && delivered.length < 2) pending.push({ path: steps, resumed: delivered });
      } catch (error) { reject(error); }
    }
  }
  throw new Unsupported(timing ?? "No complete batch with distinct echoed read replies and distinct terminal results at time zero");
}

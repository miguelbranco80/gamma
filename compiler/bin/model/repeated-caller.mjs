// A minimum number of handled events need not imply distinct payloads.
// Try the same data with fresh event IDs. Submit one duplicate ID too,
// so the witness distinguishes independent submissions from redelivery.
import { ArithmeticError, ContractError, ProtocolError, RefinementError, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { starts } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { examples } from "./sample-values.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { arguments: 4, payloads: 24, submissions: 6, scenarios: 128, witnesses: 8 };

function targets(report) {
  const timers = new Set(report?.projection?.timerDeclarations?.map(t => t.event));
  return (report?.automatic?.history ?? []).flatMap(({ kind, name, minimumHandled, triggeredBy }) =>
    triggeredBy.filter(event => minimumHandled[event] >= 2 && !event.includes("::") && !timers.has(event))
      .map(event => ({ event, minimum: minimumHandled[event], kind, name })));
}

// Use an ordinary generated program with the SQLite store. Stop at the
// first command. A request issued before the repeated event cannot count.
function run(p, init, kind, payload, pending, result, gaps) {
  const { machine } = p;
  const id = "sample";
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "sample", nowMs: () => 0 });
  try {
    let step = db.createInstance(machine, id, init);
    const trace = [{ atMs: 0, init, state: step.state.tag }];
    const queued = db.db.prepare("SELECT 1 FROM outbox LIMIT 1");
    if (queued.get()) { gaps.add("initial request"); return; }
    for (let count = 1; count <= bounds.submissions; count++) {
      if (machine.terminalTags.has(step.state.tag)) return;
      const before = step.state;
      const source = machine.source.states[before.tag];
      if (!Object.hasOwn(source.on, kind)) {
        if (source.defer.includes(kind)) gaps.add("deferred");
        else if (count === 1) gaps.add("no initial handler for " + kind);
        return;
      }
      const event = { kind, payload, eventId: "input-" + count };
      step = db.dispatchEvent(machine, id, event);
      requireThat(step.accepted && !step.duplicate && !step.deferred, "Fresh event was not handled");
      result.explored.handled++;
      trace.push({ atMs: 0, event, state: step.state.tag, line: source.on[kind], status: "handled" });
      const done = machine.terminalTags.has(step.state.tag);
      if (done || queued.get()) {
        const claims = db.claimPendingOutbox(id, 0, machine.protocol.command);
        const requests = claims.map(({ attemptId, kind, payload }) => ({ attemptId, kind, payload }));
        for (const target of pending) {
          if (target.event !== kind || count < target.minimum) continue;
          const reached = target.kind === "terminal" ? done && step.state.tag === target.name
            : requests.some(r => r.kind === target.name);
          if (!reached) continue;
          const views = Object.fromEntries(Object.entries(p.views).map(([name, view]) => [name, view(step.state)]));
          result.witnesses.push({ ...target, count, payload, trace, views, requests });
          pending.delete(target);
          if (result.witnesses.length >= bounds.witnesses) break;
        }
        return;
      }
      if (count === 1) {
        // The duplicate arrives while another submission could still matter.
        const duplicate = db.dispatchEvent(machine, id, event);
        requireThat(duplicate.duplicate && !duplicate.accepted && duplicate.version === step.version &&
          same(duplicate.state, step.state) && !queued.get(), "Repeated event ID was not ignored");
        result.explored.duplicates++;
        trace.push({ atMs: 0, event, state: step.state.tag, status: "duplicate" });
      }
      if (same(before, step.state)) return;
    }
    gaps.add("submissions");
  } finally { db.close(); }
}

export async function repeatedCallers(compiler, file, report, digest) {
  const candidates = targets(report);
  if (!candidates.length) return;
  const result = {
    status: "unverified", bounds, explored: { scenarios: 0, handled: 0, duplicates: 0, rejected: 0 }, witnesses: [],
    scope: "A fresh SQLite instance with executable guards, time fixed at zero and only one kind of caller input. " +
      "Look for a first request or terminal triggered by repeated identical data. A fresh event ID is a separate submission. " +
      "The same data can be intentional. No conclusion about distinct people, transport failures or recipient commits.",
  };
  const gaps = new Set();
  try {
    const meta = await program(compiler, file);
    requireThat(digest === undefined || meta.info.digest === digest, "Generated program changed since the model comparison");
    const pending = new Set(candidates.filter(t =>
      meta.machine.inputs.events.has(t.event) && meta.layout.events[t.event] !== null));
    if (!pending.size) return;
    requireThat(!meta.machine.local, "A local call needs a bound peer");
    const p = await program(compiler, file, meta);
    result.program = p.info;
    const events = new Set([...pending].map(t => t.event));
    outer: for (const { init } of starts([p], bounds)) {
      for (const kind of events) {
        const values = examples(p, p.layout.events[kind], bounds.payloads, [init]);
        if (!values.length) gaps.add("no payload for " + kind);
        for (const payload of values) {
          if (![...pending].some(t => t.event === kind)) break;
          if (result.explored.scenarios >= bounds.scenarios) { gaps.add("scenarios"); break outer; }
          result.explored.scenarios++;
          try { run(p, init, kind, payload, pending, result, gaps); }
          catch (e) {
            if (!(e instanceof ArithmeticError || e instanceof ContractError ||
                  e instanceof ProtocolError || e instanceof RefinementError)) throw e;
            gaps.add(e.name);
            result.explored.rejected++;
          }
          if (!pending.size) break outer;
          if (result.witnesses.length >= bounds.witnesses) { gaps.add("witnesses"); break outer; }
        }
      }
    }
    result.unreached = [...pending];
    result.status = result.explored.handled ? "sampled" : "unreached";
  } catch (error) { result.error = error.message; }
  return { ...result, gaps: [...gaps] };
}

export function printRepeatedCallers(samples, log = console.log) {
  if (!samples) return;
  if (samples.error) log("  Could not test repeated caller data.", samples.error);
  for (const w of samples.witnesses.slice(0, 3)) {
    const body = JSON.stringify(w.payload);
    log("  In SQLite,", w.count, "separate", w.event, "submissions with identical data",
      w.kind === "request" ? "queued" : "reached", w.name);
    const route = w.trace.filter(t => t.status === "handled").map(t => "L" + t.line).join(" → ");
    log("   ", route, "·", body.length > 120 ? body.slice(0, 119) + "…" : body);
  }
  if (samples.witnesses.length) log("  Each submission had a fresh event ID. SQLite ignored a redelivery of the first ID.");
  if (samples.witnesses.length > 3) log(" ", samples.witnesses.length - 3, "more examples in --json");
}

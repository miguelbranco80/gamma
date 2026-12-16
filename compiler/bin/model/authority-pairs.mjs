// Hold an exchange fixed, then ask what can still vary in a write using
// its answer. The input kinds and fields come from executable source.
// A copy says nothing about the purpose of an answer or a caller's knowledge.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { crossedFields } from "./crossed-fields.mjs";
import { enforcedProgram, supported } from "./compare-rules.mjs";
import { revisit } from "./compare-revisit.mjs";
import { advance, starts } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { distinct } from "./sample-values.mjs";

const at = (value, path) => path.reduce((v, key) => v?.[key], value);
const limits = { traces: 64, pairs: 8, pathsPerSource: 1, crossedFields: 8 };

function links({ automatic, requestSources }) {
  const writes = automatic.requests.filter(r => r.kind === "write").map(r => r.operation);
  const local = new Set(automatic.requests.filter(r => r.kind === "local").map(r => r.operation));
  const alarms = new Set(automatic.timers.map(t => t.event));
  const origins = new Map(requestSources.replyOrigins.map(r => [r.field, r.sources]));
  const rows = new Map();
  for (const { name, copyFrom } of requestSources.fields) {
    const operation = writes.find(op => name.startsWith(op + "."));
    if (!operation || copyFrom.length !== 1 || copyFrom[0][0] !== "input") continue;
    const [, event, ...from] = copyFrom[0];
    if (alarms.has(event) || local.has(event.split("::")[0])) continue;
    const candidates = origins.get(name);
    const source = candidates?.[0];
    if (event.includes("::") && (candidates?.length !== 1 || source.saturated ||
        source.reply !== event || !same(source.path, from))) continue;
    const key = JSON.stringify([operation, event, source?.receivedIn, source?.later]);
    if (!rows.has(key)) rows.set(key, { operation, event, source, copies: [] });
    rows.get(key).copies.push({ name, from, to: name.slice(operation.length + 1).split(".") });
  }
  return [...rows.values()];
}

const copied = (row, payload, write) => row.copies.every(c =>
  at(payload, c.from) !== undefined && same(at(payload, c.from), at(write, c.to)));

// Retain an actual path into a new, still pending write. When two requests
// got the same answer, wait for a sample that distinguishes their values.
function seed(row, command, trace) {
  const arrivals = trace.filter(t => t.event?.kind === row.event);
  if (!row.source && arrivals.length !== 1) return;
  if (arrivals.filter(t => copied(row, t.event.payload, command.payload)).length !== 1) return;
  row.seed = { trace, attemptId: command.attemptId };
}

// Check each delivery against the newly computed pending work and clock.
// A different start might have cancelled an attempt or changed a deadline.
function run(p, bounds, row, init) {
  const { trace, attemptId } = row.seed;
  const path = [{ ...trace[0], init }, ...trace.slice(1)];
  const seen = [], prior = [];
  const result = revisit([p], bounds, path, ([before], input, index) => {
    let selected;
    const step = advance(p, before, input, (state, event, decision) => {
      if (event?.kind === row.event && !decision.deferred && Object.hasOwn(p.machine.source.states[state].on, row.event)) {
        const request = before.pending.find(c => c.attemptId === event.attemptId);
        if (request || p.machine.inputs.events.has(row.event)) seen.push({ event, request, receivedIn: state });
      }
      for (const t of decision.transfers ?? []) {
        if (t.kind === "call") prior.push({ kind: t.operation, payload: t.subject });
      }
      for (const command of decision.outboxCmds) {
        if (index === trace.length - 1 && command.attemptId === attemptId && command.kind === row.operation) {
          const exchange = seen.at(-1 - (row.source?.later ?? 0));
          if (exchange && (!row.source || exchange.receivedIn === row.source.receivedIn) &&
              copied(row, exchange.event.payload, command.payload)) {
            selected = { exchange, prior: [...prior], command };
          }
        }
        prior.push(command);
      }
    });
    if (!step.frame) return { blocked: true };
    if (selected && step.frame.pending.includes(selected.command)) return { change: selected };
    return { frames: [step.frame], done: step.observation.done };
  });
  return result.change;
}

function changes(field, before, after) {
  if (same(before, after)) return [];
  if (before && after && typeof before === "object" && typeof after === "object" &&
      !Array.isArray(before) && same(Object.keys(before), Object.keys(after))) {
    return Object.keys(before).flatMap(k => changes(field + "." + k, before[k], after[k]));
  }
  return [{ field, before, after }];
}

function witness(row, varied, init, a, b) {
  if (!a || !b || !same(a.exchange, b.exchange)) return;
  const changed = changes(row.operation, a.command.payload, b.command.payload);
  if (!changed.length) return;
  const alsoChanged = new Set();
  for (let i = 0; i < Math.max(a.prior.length, b.prior.length); i++) {
    if (same(a.prior[i], b.prior[i])) continue;
    for (const cmd of [a.prior[i], b.prior[i]]) if (cmd) alsoChanged.add(cmd.kind);
  }
  const { event, request, receivedIn } = a.exchange;
  return {
    operation: row.operation, writeAttemptId: row.seed.attemptId,
    event: event.kind, receivedIn, sourceKind: request ? "reply" : "caller",
    copies: row.copies.map(c => c.name), ...(request && { request }), answer: event.payload,
    changed, alsoChanged: [...alsoChanged], varied: [varied], events: row.seed.trace.slice(1),
    before: { init: row.seed.trace[0].init, write: a.command.payload }, after: { init, write: b.command.payload },
  };
}

async function search(compiler, file, digest, bounds, rows, result, sources) {
  const p = await enforcedProgram(compiler, file);
  requireThat(p.info.digest === digest, "Program changed before the paired executions");
  supported([p]);
  const inputs = [...starts([p], bounds)].map(t => t.init);
  const found = [], crossed = new Map();
  function attempt(row, init) {
    result.tried++;
    try {
      const sample = run(p, bounds, row, init);
      if (sample) {
        result.accepted++;
        if (row.source && !crossed.has(row) && crossed.size < limits.crossedFields) {
          const crossing = crossedFields(sources, p.layout, row, init, sample);
          if (crossing) crossed.set(row, { row, crossing });
        }
      } else result.unavailable++;
      return sample;
    } catch (error) {
      if (![ArithmeticError, ContractError, ProtocolError, RefinementError].some(e => error instanceof e)) throw error;
      result.rejected++;
    }
  }
  outer: for (const row of rows) {
    if (!row.seed) continue;
    if (result.tried >= limits.traces) break;
    const original = row.seed.trace[0].init;
    const a = attempt(row, original);
    if (!a) continue;
    for (const name of Object.keys(original)) {
      if (name === p.key) continue;
      for (const value of distinct(inputs.map(v => v[name]))) {
        if (same(original[name], value)) continue;
        if (result.tried >= limits.traces) break outer;
        const init = { ...original, [name]: value };
        const b = attempt(row, init);
        if (b && same(a.exchange, b.exchange)) result.matched++;
        const pair = witness(row, name, init, a, b);
        if (!pair) continue;
        found.push({ row, pair });
        if (found.length >= limits.pairs) break outer;
        break;
      }
    }
  }
  if (!found.length && !crossed.size) return;
  // Rebuild with the ordinary runtime. Replay the serialized examples from creation.
  const plain = await enforcedProgram(compiler, file, p);
  for (const { row, crossing } of JSON.parse(JSON.stringify([...crossed.values()]))) {
    const init = crossing.trace[0].init;
    const sample = run(plain, bounds, row, init);
    requireThat(sample && same(crossing, crossedFields(sources, plain.layout, row, init, sample)), "A field change failed to replay");
    result.crossedFields.push({ ...crossing, replayed: true });
  }
  for (const { row, pair } of JSON.parse(JSON.stringify(found))) {
    const a = run(plain, bounds, row, pair.before.init);
    const b = run(plain, bounds, row, pair.after.init);
    requireThat(same(pair, witness(row, pair.varied[0], pair.after.init, a, b)), "A pair failed to replay");
    result.pairs.push({ ...pair, replayed: true });
  }
}

export function authorityPairs(model) {
  const rows = links(model);
  if (!rows.length) return;
  return {
    observe(step, trace) {
      for (const row of rows) {
        if (row.seed) continue;
        for (const command of step.commands) {
          if (command.kind === row.operation && step.frame.pending.includes(command)) seed(row, command, trace);
        }
      }
    },
    async replay(compiler, file, digest, bounds) {
      const result = {
        status: "unverified", eligible: rows.length, seeded: rows.filter(r => r.seed).length,
        tried: 0, accepted: 0, rejected: 0, unavailable: 0, matched: 0, pairs: [], crossedFields: [], limits,
        scope: "A field change compares two records within one guarded execution. A pair compares two separate starts. " +
          "Pairs change one argument and keep any declared service key, synthetic events and times fixed. " +
          "Match the selected request and reply, or the caller input alone. Other requests may differ. " +
          "No claim about delivery, intent or what a recipient knew. Missing pairs are inconclusive.",
      };
      if (!result.seeded) return { ...result, status: "unreached" };
      try {
        await search(compiler, file, digest, bounds, rows, result, model.requestSources);
        result.status = result.accepted ? "sampled" : "unreached";
      } catch (error) { result.error = error.message; }
      return result;
    },
  };
}

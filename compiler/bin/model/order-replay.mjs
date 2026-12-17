// The order model shares a value across repeated reads of a field.
// Otherwise it varies valid arguments independently. Only a real caller
// can demonstrate a different first error.
import { ArithmeticError, createRunner, ProtocolError, RefinementError, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { requireThat, same } from "./load.mjs";
import { distinct, examples } from "./sample-values.mjs";

function failure(e) {
  const { name, message } = e;
  if (e instanceof ArithmeticError) return { name, message, operator: e.operator };
  if (e instanceof ProtocolError) return { name, message, path: e.path };
  if (e instanceof RefinementError && Number.isSafeInteger(e.value) && !Object.is(e.value, -0)) {
    return { name, message, typeName: e.typeName, predicate: e.predicate, value: e.value };
  }
  throw e;
}

// Include all rows, even the consumed event IDs and the SQLite sequence.
function snapshot(db, callbacks) {
  requireThat(db.isTransaction === false, "Expected a closed dispatch transaction");
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const rows = tables.map(({ name }) => [name, db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all()]);
  return { rows, callbacks: structuredClone(callbacks) };
}

function run({ machine, views }, { instanceId, atMs, init, event }) {
  const callbacks = [];
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => atMs,
    onTrace: step => callbacks.push({ step }) });
  try {
    const runner = createRunner(machine, store, {
      execEmit: emit => callbacks.push({ emit }),
      execSend() { throw new Error("Unexpected adapter call"); },
    });
    let start, projection;
    try {
      start = runner.create(instanceId, structuredClone(init));
      if (!start.accepted || start.duplicate || start.deferred || machine.terminalTags.has(start.state.tag)) return;
      if (!Object.hasOwn(machine.source.states[start.state.tag].on, event.kind)) return;
      projection = Object.fromEntries(Object.entries(views).map(([k, view]) => [k, view(start.state)]));
      machine.protocol.event(structuredClone(event));
    } catch (e) {
      // A rejected start, view or input cannot demonstrate a handler change.
      if (e instanceof ProtocolError || e instanceof RefinementError || e instanceof ArithmeticError) return;
      throw e;
    }
    const prior = snapshot(store.db, callbacks);
    try {
      runner.dispatch(instanceId, structuredClone(event));
    } catch (e) {
      const error = failure(e);
      requireThat(same(prior, snapshot(store.db, callbacks)), "Dispatch changed SQLite rows or callbacks on rejection");
      return { prefix: { start, projection, prior }, error };
    }
  } finally { store.close(); }
}

export function replayOrder(pair, assignment) {
  if (pair.some(p => p.key || p.machine.local)) return;
  const first = pair[0];
  const model = Object.values(assignment), values = new Set(model);
  const hints = {
    integers: [...model.filter(Number.isSafeInteger), ...first.hints.integers],
    strings: [...model.filter(x => typeof x === "string"), ...first.hints.strings],
  };
  const score = v => v && typeof v === "object"
    ? Object.values(v).reduce((sum, x) => sum + score(x), 0) : Number(values.has(v));
  function choices(shape) {
    const seeds = examples({ ...first, hints }, shape, 12).sort((a, b) => score(b) - score(a));
    // One caller payload can hold both records. Also try their scalar
    // values together in declaration order. No field name is trusted.
    let i = 0;
    function fill(x) {
      if (x && typeof x === "object" && !Array.isArray(x)) {
        return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fill(v)]));
      }
      return i < model.length && typeof model[i] === typeof x ? model[i++] : x;
    }
    const together = fill(seeds[0]);
    if (seeds.length && i === model.length) seeds.unshift(together);
    return distinct(seeds).slice(0, 6);
  }
  const starts = choices(["record", first.layout.args]);
  const kinds = [...first.machine.inputs.events].filter(kind =>
    pair.every(({ machine: m }) => m.inputs.events.has(kind) && !m.inputs.timers.has(kind) && !m.inputs.replies.has(kind)));
  for (const kind of kinds.slice(0, 4)) {
    const payloads = choices(first.layout.events[kind]);
    for (const init of starts) for (const payload of payloads) {
      const event = { kind, eventId: "first", ...(payload === undefined ? {} : { payload }) };
      const input = { instanceId: "one", atMs: 0, init };
      const [a, b] = pair.map(p => run(p, { ...input, event }));
      if (!a || !b || !same(a.prefix, b.prefix) || same(a.error, b.error)) continue;
      return { path: "first public error", before: a.error, after: b.error, input, event, replayed: true, rolledBack: true };
    }
  }
}

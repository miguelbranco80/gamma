// Explore concrete public decisions by replaying prefixes through the
// compiled program and the SQLite store. Never synthesize a machine state.
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { requireThat, same } from "./load.mjs";
import { compare, location, Mismatch } from "./observe.mjs";

const timeout = { tag: "TimedOut" }, crash = { tag: "UncertainCrash" };

export function context(bindings, rule, example) {
  const service = bindings.gammaEntry?.model;
  const machines = Object.values(bindings).filter(v => v?.source && v?.protocol && typeof v?.step === "function");
  requireThat(machines.length === 1 && !machines[0].local, "Need one compiled machine or task without a local worker");
  const machine = machines[0];
  const views = service?.views ?? bindings[Object.keys(bindings).find(k => k.endsWith("Views"))];
  if (rule.view) requireThat(views && Object.hasOwn(views, rule.view), "Unknown public view " + rule.view);
  const project = state => rule.view ? views[rule.view](state) : state;
  const { write, lookup } = example;
  const answers = { write: { success: write.ok, timeout, crash }, read: { success: lookup.found, timeout } };
  if (lookup.missing) answers.read.missing = lookup.missing;
  for (const [mode, cmd] of [["write", write], ["read", lookup]]) {
    const actual = [...machine.inputs.replies].filter(s => s.startsWith(cmd.op + "::")).sort();
    const expected = Object.values(answers[mode]).map(r => cmd.op + "::" + r.tag).sort();
    requireThat(same(actual, expected), "Expected complete reply coverage for " + cmd.op +
      ". Declared " + actual.join(", ") + ". Supplied " + expected.join(", "));
    for (const reply of Object.values(answers[mode])) machine.protocol.reply(cmd.op, reply);
  }
  const id = service ? example.args[service.key] : "witness";
  requireThat(typeof id === "string" && id.length > 0, "Need a nonempty task key");
  return { machine, example, id, project, answers };
}

export function open(c, dbPath, bootId, clock, execSend, onTrace) {
  const { machine, id } = c;
  const store = new SqliteGammaStore({ dbPath, bootId, nowMs: () => clock.now, onTrace });
  const runner = createRunner(machine, store, {
    execEmit() { throw Error("Emits are outside the outcome model"); },
    execSend: execSend ?? (() => { throw Error("Unexpected transport during sampling"); }),
  });
  function deliver(event) {
    const result = runner.dispatch(id, event);
    requireThat(result.accepted && !result.duplicate && !result.deferred, "Did not accept " + event.kind);
  }
  function claim() {
    const claims = store.claimPendingOutbox(id, clock.now, machine.protocol.command);
    requireThat(claims.length <= 1 && claims.every(cmd => cmd.safeUntilMs === null),
      "Outcomes require at most one outstanding command and no cutoff");
    return claims[0];
  }
  function answer(command, reply) {
    machine.protocol.reply(command.kind, reply);
    deliver({ kind: command.kind + "::" + reply.tag, payload: reply.value,
      attemptId: command.attemptId, claimGen: command.claimGen });
  }
  const state = () => runner.getState(id).state;
  const timers = () => store.findDueTimers(id, Number.MAX_SAFE_INTEGER);
  function setup(steps = c.example.before) {
    runner.create(id, c.example.args);
    let at = location(machine, null, "init");
    for (const [index, step] of steps.entries()) {
      const command = claim();
      const pending = timers();
      at = location(machine, state(), step.op ? step.op + "::" + step.reply.tag : step.event ?? step.timer);
      if (step.op) {
        requireThat(!pending.length, "Setup cannot race a timer and a command");
        compare(command?.kind === step.op && same(command?.payload, step.request),
          "Setup request differs for " + step.op, [], step.request, command?.payload ?? null);
        answer(command, step.reply);
      } else if (step.event) {
        requireThat(!command && !pending.length && machine.inputs.events.has(step.event), "Expected setup event " + step.event);
        deliver({ kind: step.event, payload: step.payload });
      } else {
        requireThat(!command && pending.length === 1 && pending[0].name === step.timer, "Expected timer " + step.timer);
        const { timerId, dueAtMs } = pending[0];
        // Setup steps don't advance the clock while a timer is pending.
        const actual = dueAtMs - clock.now;
        if (step.afterMs !== undefined && actual !== step.afterMs) {
          const tag = state().tag;
          const source = machine.source.file + ":" + machine.source.states[tag].line;
          const error = new Mismatch(step.timer + " in " + tag + " at " + source + " expected " +
            step.afterMs + " ms. SQLite scheduled " + actual + " ms.",
            [{ step: index + 1, state: tag, timer: step.timer, at: source }], step.afterMs, actual);
          error.violation = "TimerDelay";
          throw error;
        }
        clock.now = dueAtMs;
        deliver({ kind: step.timer, timerId, payload: { at: clock.now } });
      }
    }
    return at;
  }
  function input(kind) {
    // Every handled event must be invocable without inventing a payload.
    try { machine.protocol.event({ kind }); }
    catch { throw Error("Outcome exploration requires a payload-free event for " + kind); }
    deliver({ kind });
  }
  return { runner, setup, state, timers, claim, answer, input, close: () => store.close() };
}

function frame(c, path) {
  const { machine, example, project } = c;
  const scope = open(c, ":memory:", "sample", { now: 0 });
  try {
    let at = scope.setup();
    for (const { event, reply } of path) {
      const pending = scope.claim();
      at = location(machine, scope.state(), event);
      if (reply) {
        requireThat(pending && event === pending.kind + "::" + reply.tag, "Prior prefix changed at " + event);
        scope.answer(pending, reply);
      } else {
        requireThat(!pending && !scope.timers().length, "Prior input now races a command or timer at " + event);
        scope.input(event);
      }
    }
    const state = scope.state(), command = scope.claim();
    const terminal = machine.terminalTags.has(state.tag);
    requireThat(!scope.timers().length, "Active timer after setup at " + state.tag);
    if (terminal) {
      requireThat(!command, "Terminal state has a pending command at " + state.tag);
      return { state, kind: "stop", value: project(state), at };
    }
    const decl = machine.source.states[state.tag];
    requireThat(!decl.defer.length, "Deferred input after setup at " + state.tag);
    const events = Object.keys(decl.on).filter(k => machine.inputs.events.has(k));
    if (!command) {
      requireThat(events.length, "No command, result or handled input at " + state.tag);
      return { state, kind: "wait", value: project(state), at, inputs: events.map(event => ({ event, at: location(machine, state, event) })) };
    }
    requireThat(!events.length, "Input races a pending command after setup at " + state.tag);
    const kind = command.readonly ? "read" : "write";
    const expected = kind === "write" ? example.write : example.lookup;
    compare(command.kind === expected.op, "Unexpected operation at " + at, path, expected.op, command.kind);
    return { state, kind, value: command.payload, op: command.kind, at };
  } finally { scope.close(); }
}

export function explore(c) {
  const ids = new Map(), frames = [], paths = [];
  function visit(path) {
    const node = frame(c, path);
    const key = JSON.stringify([node.state, node.kind, node.op, node.value]);
    if (ids.has(key)) return ids.get(key);
    requireThat(frames.length < 64, "Exceeded 64 reachable frames for an example");
    const pc = frames.push(node);
    ids.set(key, pc);
    paths.push(path);
    return pc;
  }
  visit([]);
  compare(frames[0].kind === "write", "Setup must reach the declared write", [], c.example.write.op, frames[0].kind);
  for (const [i, node] of frames.entries()) {
    if (node.kind === "stop") continue;
    if (node.kind === "wait") {
      for (const edge of node.inputs) edge.to = visit([...paths[i], { event: edge.event }]);
      continue;
    }
    for (const [edge, reply] of Object.entries(c.answers[node.kind])) {
      node[edge] = visit([...paths[i], { event: node.op + "::" + reply.tag, reply }]);
    }
  }
  return frames;
}

// A local obligation on *every* concrete frame. These checks intentionally
// include paths that would need impossible combinations of recipient answers.
// A refusal here is not a counterexample to the composed model.
export function resume(table, example, event) {
  requireThat(example.lookup.missing, "Resume_" + event + " needs a declared negative lookup");
  const node = pc => table[pc - 1];
  const paid = pc => node(pc)?.kind === "stop" && same(node(pc).value, example.confirmed);
  const read = pc => node(pc)?.kind === "read" && same(node(pc).value, example.lookup.request);
  const waiting = pc => node(pc)?.kind === "wait";
  let lookups = 0, waits = 0;
  for (const [i, f] of table.entries()) {
    const expect = (ok, why) => requireThat(ok, "Resume_" + event + " at " + f.at + " (" + f.state.tag + ") needs " + why);
    switch (f.kind) {
      case "write":
        expect(paid(f.success), "confirmation on success");
        expect(read(f.crash) && read(f.timeout), "a lookup on both crash and timeout");
        break;
      case "read":
        lookups++;
        expect(paid(f.success), "confirmation on a matching receipt");
        expect(waiting(f.missing) && waiting(f.timeout), "a waiting state on a negative lookup or timeout");
        break;
      case "wait": {
        waits++;
        const edge = f.inputs.find(e => e.event === event);
        expect(edge && read(edge.to), event + " to start the authorized lookup");
        break;
      }
      case "stop":
        expect(paid(i + 1), "a confirmed result");
        break;
      default: throw Error("Unknown decision kind " + f.kind);
    }
  }
  requireThat(waits && lookups, "No waiting or lookup frames for Resume_" + event);
  return { event, lookups, waits };
}

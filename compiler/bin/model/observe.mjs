import { keys, requireThat, same, tag } from "./load.mjs";

export class Mismatch extends Error {
  constructor(message, path, expected, actual) {
    super(message);
    this.path = path;
    this.expected = expected;
    this.actual = actual;
  }
}
export function compare(condition, message, path, expected, actual) {
  if (!condition) throw new Mismatch(message, path, expected, actual);
}
export function location(machine, state, event) {
  const line = state ? machine.source.states[state.tag]?.on[tag(event)] : machine.source.init;
  requireThat(line > 0, "Missing source coverage for " + event);
  return machine.source.file + ":" + line;
}

export function replies(op, command) {
  return Object.entries(command.replies).map(([reply, value]) => ({
    label: op + "::" + reply, value: value === null ? undefined : value,
  }));
}

export function transition(machine, args, state, event, command, value, queue) {
  const ctx = machine.extractContext(args);
  machine.protocol.context(ctx);
  const next = () => 1; // one pending command, no observable attempt identity
  if (!state) {
    machine.protocol.arguments(args);
    return machine.init(args, next, 0, ctx);
  }
  const input = { kind: tag(event), payload: value };
  // This model has one pending command and no lease reclamation.
  const request = command && machine.keyedReplies?.has(input.kind) ? { ...command, claimGen: 1 } : undefined;
  if (request) Object.assign(input, { attemptId: request.attemptId, claimGen: request.claimGen });
  machine.protocol.event(input);
  if (command) {
    const [, reply] = input.kind.split("::");
    machine.protocol.exchange(command.kind, command.payload, ctx, { tag: reply, value }, queue);
  }
  return machine.step(state, input, next, 0, ctx, request);
}

export function validate(machine, args, step, queue) {
  requireThat(!step.deferred && !step.emits.length && !step.timers.length && !step.cancelledAttempts.length,
    "Effects other than one wait and a local transfer are outside this model");
  requireThat(step.outboxCmds.length <= 1 && (step.transfers?.length ?? 0) <= 1,
    "At most one command and one local transfer per decision");
  machine.protocol.decision(machine.version, step, machine.extractContext(args), queue);
}

// Exact payload observations are independent of the program's runtime rules.
export function identify(command, commands, path) {
  const expected = commands[command.kind];
  requireThat(expected, "Missing example command " + command.kind);
  const requests = expected.requests ?? { "": expected.request };
  const matches = Object.entries(requests).filter(([, payload]) => same(payload, command.payload));
  compare(matches.length === 1 && command.readonly === expected.read && command.safeUntilMs == null,
    "Unexpected request for " + command.kind, path, { requests, read: expected.read }, command);
  const variant = matches[0][0];
  requireThat(!variant || /^[A-Za-z_]\w*$/.test(variant), "Invalid request variant");
  return command.kind + (variant ? "/" + variant : "");
}

export function display(service, state) {
  return Object.fromEntries(Object.entries(service.views).map(([key, project]) => [key, project(state)]));
}

function explore(service, policy, client, id) {
  const { machine, cancelAt } = service;
  const { commands, inputs, local, subject, views } = client;
  const nodes = [{ view: "New", effect: "Submit", terminal: false, cancel: false }];
  const rows = [[]];
  const frames = [{ path: [] }];
  const observed = new Set();
  for (let from = 0; from < frames.length; from++) {
    const frame = frames[from];
    const { state, cmd } = frame;
    if (nodes[from].terminal) continue;
    const choices = !state ? [{ label: "Submit" }]
      : cmd ? replies(cmd.kind, commands[cmd.kind])
      : Object.entries(local).map(([label, value]) => ({ label, value }));
    if (nodes[from].cancel) choices.push({ label: "Cancel" });
    for (const { label, value } of choices) {
      const at = location(machine, state, label);
      const path = [...frame.path, { caller: id, event: label, at }];
      const [expectedView, expectedEffect] = policy.after[label];
      let step;
      try {
        if (state && !cmd && label !== "Cancel") {
          machine.protocol.exchange(machine.local.operation, subject, machine.extractContext(inputs),
            { tag: tag(label).split("::")[1], value });
        }
        step = transition(machine, inputs, state, label, label === "Cancel" ? undefined : cmd, value);
        validate(machine, inputs, step);
      } catch (error) {
        if (error.name === "ContractError") throw new Mismatch(error.message, path, "accepted", "rolled back");
        throw error;
      }
      const pending = step.outboxCmds[0];
      const transfer = step.transfers?.[0];
      const next = step.nextState;
      const terminal = machine.terminalTags.has(next.tag);
      compare(Number(!!pending) + Number(!!transfer) + Number(terminal) === 1,
        "A client must finish or wait for exactly one result", path, expectedEffect, step);
      if (transfer) {
        compare(transfer.kind === "call" && transfer.operation === machine.local?.operation &&
          step.entered && same(transfer.subject, subject), "Unexpected local request", path, subject, transfer);
      }
      const effect = pending ? identify(pending, commands, path) : transfer?.operation ?? "Done";
      const actual = display(service, next);
      compare(same(actual, views[expectedView]), "Public view after " + label, path, views[expectedView], actual);
      compare(effect === expectedEffect, "Next operation after " + label, path, expectedEffect, effect);
      const cancel = cancelAt === next.tag;
      compare(cancel === policy.cancelWhile.includes(effect), "Cancellation window after " + label, path,
        policy.cancelWhile.includes(effect), cancel);
      observed.add(label);
      let to = frames.findIndex(other => same(next, other.state) && same(pending, other.cmd));
      if (to < 0) {
        requireThat(frames.length < 128, "More than 128 concrete client frames. Refusing incomplete exploration");
        to = frames.length;
        frames.push({ state: next, cmd: pending, path });
        nodes.push({ view: expectedView, effect, terminal, cancel });
        rows.push([]);
      }
      rows[from].push({ event: label, to, at });
    }
  }
  keys(Object.fromEntries([...observed].map(k => [k, true])), Object.keys(policy.after), "Reachable answers");
  return { nodes, rows };
}

export function observe(model) {
  return model.clients.map((client, index) => explore(model.service, model.policy, client, index + 1));
}

export function summary(tables) {
  return tables.map(({ nodes, rows }) => ({
    frames: nodes.length, edges: rows.flat().length, observations: [...new Set(rows.flat().map(r => r.event))].sort(),
  }));
}

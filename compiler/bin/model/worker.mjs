// Enumerate each ordered batch and all sampled recipient replies using the
// compiled worker. The model checker will decide which rows are reachable.
import { coverage, expand, option, requireThat, same } from "./load.mjs";
import { compare, identify, location, Mismatch, replies, transition, validate } from "./observe.mjs";

export function worker(model, program, commands) {
  const { service, clients } = model;
  const m = program.machine;
  const port = service.machine.local;
  requireThat(clients.length === 2, "Composition requires two distinct client examples");
  requireThat(port?.role === "task" && m.local?.role === "writer" && port.operation === m.local.operation &&
    port.reply === m.local.reply && port.signature === m.local.signature, "Local call and worker signatures disagree");
  requireThat(!same(clients[0].subject, clients[1].subject), "Two indistinguishable local requests");
  requireThat(m.inputs.events.size === 0, "Independent worker events need a larger model");
  coverage(m, commands);
  const client = i => clients[i - 1];
  const queue = ids => ids.length ? {
    operation: port.operation, head: client(ids[0]).subject, tail: option(ids.length === 2 ? client(ids[1]).subject : undefined),
  } : undefined;
  const resolve = (ids, batch) => {
    const { head: subject, tail } = queue(ids);
    return expand(commands, { ...client(ids[0]).env, subject, tail, batch });
  };
  const nodes = [{ ids: [], effect: "Idle", seq: 0 }], rows = [[]], frames = [null], starts = [];
  const events = new Set();
  const used = new Set();
  function advance(ids, args, frame, label, value) {
    const at = location(m, frame?.state, label);
    const path = [...(frame?.path ?? []), { caller: ids[0], event: label, at }];
    const step = transition(m, args, frame?.state, label, frame?.cmd, value, queue(ids));
    const reply = step.transfers?.[0];
    const rest = reply ? ids.slice(1) : ids;
    validate(m, args, step, queue(rest));
    let answer = "";
    if (reply) {
      const original = client(ids[0]);
      compare(reply.kind === "reply" && reply.operation === port.operation && same(reply.subject, original.subject),
        "Wrong local reply route", path, original.subject, reply);
      const matches = Object.entries(original.local).filter(([, v]) => same(v, reply.value));
      compare(matches.length === 1, "Unrecognized evidence for the assigned caller", path, original.local, reply.value);
      answer = matches[0][0];
    }
    const cmd = step.outboxCmds[0];
    const done = m.terminalTags.has(step.nextState.tag);
    compare(done === !rest.length && done === !cmd, "Worker lost its callers or its wait", path, rest, step);
    compare(frame || !reply, "Cannot reply in the initializer", path, "send", reply);
    if (done) return { event: label, to: 0, answer, at };
    const effect = identify(cmd, resolve(rest, args.batch), path);
    used.add(effect);
    let to = frames.findIndex(f => f && same(f.args, args) && same(f.ids, rest) &&
      same(f.state, step.nextState) && same(f.cmd, cmd));
    if (to < 0) {
      requireThat(frames.length < 256, "Over 256 worker frames. Refusing a partial model");
      to = frames.length;
      frames.push({ ids: rest, args, state: step.nextState, cmd, path });
      nodes.push({ ids: rest, effect, seq: JSON.parse(args.batch)[2] });
      rows.push([]);
    }
    return { event: label, to, answer, at };
  }

  function checked(ids, args, frame, label, value) {
    try { return advance(ids, args, frame, label, value); }
    catch (error) {
      if (error.name !== "ContractError") throw error;
      const at = location(m, frame?.state, label);
      const path = [...(frame?.path ?? []), { caller: ids[0], event: label, at }];
      throw new Mismatch(error.message, path, "accepted", "rolled back");
    }
  }

  // A one-item batch can be either the first or the second flush. Use
  // both actual sequence numbers rather than a fixed example batch key.
  for (const ids of [[1], [2], [1, 2], [2, 1]]) {
    for (const seq of ids.length === 1 ? [1, 2] : [1]) {
      const { head, tail } = queue(ids);
      const args = { batch: JSON.stringify(["writer", port.operation, seq]), head, tail };
      starts.push({ ids, seq, ...checked(ids, args, null, "Flush") });
    }
  }
  for (let from = 1; from < frames.length; from++) {
    const f = frames[from];
    const name = f.cmd.kind;
    const command = resolve(f.ids, f.args.batch)[name];
    for (const { label, value } of replies(name, command)) {
      events.add(label);
      rows[from].push(checked(f.ids, f.args, f, label, value));
    }
  }
  for (const [name, command] of Object.entries(commands)) {
    const choices = command.requests ? Object.keys(command.requests).map(k => name + "/" + k) : [name];
    for (const key of choices) requireThat(used.has(key), "Unexercised worker request " + key);
  }
  return { nodes, rows, starts, events: [...events].sort() };
}

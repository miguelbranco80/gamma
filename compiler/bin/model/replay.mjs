// Run a TLC reachability witness on the real store. Only the external reply
// is supplied by the fixture. Queue routing, transfer atomicity, claims,
// commands and public answers come from the compiled program and SQLite.
import { SqliteGammaStore, createRunner } from "../../../runtime/src/index.ts";
import { expand, option, requireThat, same, tag } from "./load.mjs";
import { display, identify } from "./observe.mjs";

function openStore(ids, model, writer, config, tables) {
  const { service, clients } = model;
  const client = i => clients[i - 1];
  const key = i => client(i).env.operation;
  const db = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => 0, bootId: "witness" });
  let batch, current, prior, consumed;
  const effects = {
    execEmit() { throw new Error("Unexpected emit"); },
    async execSend(claim) {
      const { event, caller } = current;
      const [operation, answer] = event.split("::");
      const commands = claim.instanceId === batch ? workerExamples(prior.active) : client(caller).commands;
      requireThat(claim.kind === operation && Object.hasOwn(commands[operation].replies, answer), "Unexpected send " + claim.kind);
      identify(claim, commands, [current]);
      const value = commands[operation].replies[answer];
      return value === null ? { tag: tag(answer) } : { tag: tag(answer), value };
    },
  };
  const workerExamples = order => {
    const head = client(order[0]);
    return expand(config.commands, { ...head.env, subject: head.subject, batch,
      tail: option(order.length === 2 ? client(order[1]).subject : undefined) });
  };
  const activeRows = db.db.prepare("SELECT kind,payload_json,readonly,safe_until_ms FROM outbox " +
    "WHERE instance_id = ? AND status IN ('Pending','Dispatched')");
  function checkCommand(id, effect, commands) {
    const rows = activeRows.all(id);
    if (["Done", service.machine.local.operation, "Idle"].includes(effect)) {
      requireThat(!rows.length, "Unexpected pending request for " + id);
      return;
    }
    requireThat(rows.length === 1, "Expected a single pending request for " + id);
    const r = rows[0];
    const actual = identify({ kind: r.kind, payload: JSON.parse(r.payload_json), readonly: !!r.readonly,
      safeUntilMs: r.safe_until_ms }, commands, [current]);
    requireThat(actual === effect, "Wrong persisted command for " + id);
  }
  try {
    const queue = db.linkWriter(service.machine, writer.machine, (subject, answer) => {
      const c = client(current.caller);
      consumed++;
      return !!current.answer && same(subject, c.subject) && same(answer, c.local[current.answer]);
    });
    const callers = createRunner(service.machine, db, effects);
    const helper = createRunner(writer.machine, db, effects);
    prior = { active: [], waiting: [], pc: [0, 0], worker: 0 };
    async function take(step) {
      current = step;
      consumed = 0;
      const { event, caller, active, waiting, pc, worker } = step;
      const taking = ids.includes(caller);
      if (!taking) {
        requireThat(same(prior.waiting, waiting) && same(prior.active, active) && prior.worker === worker &&
          ids.every(i => pc[i - 1] === prior.pc[i - 1]), "Another store changed during a local step");
      } else if (event === "Submit") callers.create(key(caller), client(caller).inputs);
      else if (event === "Cancel") {
        requireThat(callers.getState(key(caller)).state.tag === service.cancelAt, "Unavailable cancellation");
        requireThat(callers.dispatch(key(caller), { kind: "Cancel" }).accepted, "Cancel failed");
      } else if (event === "Flush") {
        batch = queue.flush();
        requireThat(batch && prior.waiting[0] === caller, "Cannot flush this prefix");
      } else if (service.machine.inputs.replies.has(tag(event))) {
        requireThat((await callers.pump(key(caller))).intentsDispatched === 1, "Caller did not dispatch");
      } else {
        requireThat(batch && prior.active[0] === caller, "Wrong worker owner");
        requireThat((await helper.pump(batch)).intentsDispatched === 1, "Worker did not dispatch");
      }
      requireThat(consumed === Number(taking && !!step.answer), "Local delivery disagrees with model");
      const routes = db.db.prepare("SELECT caller,batch,subject_json FROM local_calls WHERE answer_json IS NULL ORDER BY seq").all();
      requireThat(same(routes.map(r => r.caller), [...active, ...waiting].map(key)), "Queue differs from model");
      for (const [j, r] of routes.entries()) {
        requireThat(r.batch === (j < active.length ? batch : null), "Wrong batch assignment");
        requireThat(same(JSON.parse(r.subject_json), client([...active, ...waiting][j]).subject), "Changed queued arguments");
      }
      for (const i of ids) {
        const saved = callers.getState(key(i));
        const node = tables.callers[i - 1].nodes[pc[i - 1]];
        if (pc[i - 1] === 0) { requireThat(saved === null, "Unexpected client"); continue; }
        requireThat(saved && same(display(service, saved.state), client(i).views[node.view]), "Diverging client view " + i);
        requireThat(service.machine.terminalTags.has(saved.state.tag) === node.terminal &&
          (service.cancelAt === saved.state.tag) === node.cancel, "Diverging ticket options");
        checkCommand(key(i), node.effect, client(i).commands);
      }
      if (batch) {
        const frame = helper.getState(batch);
        requireThat(frame && writer.machine.terminalTags.has(frame.state.tag) === (worker === 0), "Worker completion differs");
        if (worker) requireThat(JSON.parse(batch)[2] === tables.worker.nodes[worker].seq, "Unexpected batch number");
        checkCommand(batch, tables.worker.nodes[worker].effect, worker ? workerExamples(active) : {});
      }
      prior = step;
    }
    return { take, close: () => db.close() };
  } catch (e) {
    db.close();
    throw e;
  }
}

export async function replay(trace, model, writer, config, tables, independent) {
  const stores = [];
  try {
    for (const ids of independent ? [[1], [2]] : [[1, 2]]) {
      stores.push(openStore(ids, model, writer, config, tables));
    }
    for (const step of trace) {
      requireThat([1, 2].includes(step.caller) && step.pc.length === 2, "Bad caller in history");
      requireThat(independent ? step.stores?.length === 2 : step.stores === undefined, "Wrong deployment in history");
      for (const [k, store] of stores.entries()) {
        await store.take(independent ? { ...step, ...step.stores[k] } : step);
      }
    }
    return trace.length;
  } finally { for (const store of stores) store.close(); }
}

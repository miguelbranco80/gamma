// A rejected tuple is a protocol difference. To exhibit a release failure
// it must also match a call actually created by the previous program.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { admission, checkLossProposal } from "./guard-evidence.mjs";
import { assignedLoss, assignments, linkAssignment, writeAssignment } from "./guard-writer.mjs";
import { requireThat, same } from "./load.mjs";
import { examples } from "./sample-values.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { linkCaller, program, session } from "./upgrade-store.mjs";
import { defaults, writeCheckpoint } from "./upgrade.mjs";
import { rejects } from "./validator-inputs.mjs";

const bounds = { ...defaults, targets: 6, prefixes: 16, depth: 3 };

function starts(p, context) {
  const extra = Object.keys(p.layout.args).filter(k => !Object.hasOwn(context, k));
  const fields = Object.fromEntries(extra.map(k => [k, p.layout.args[k]]));
  const args = extra.length ? examples(p, ["record", fields], bounds.arguments, [context]) : [{}];
  return args.map(a => [{ atMs: 0, init: { ...a, ...context } }]);
}

// Only use checked old launches and ordinary runner actions. In particular
// do not insert a model payload into the outbox or assert a private state.
async function prefixFor(p, target, gaps) {
  const todo = starts(p, target.lost.context);
  for (let n = 0; n < Math.min(bounds.prefixes, todo.length); n++) {
    const run = session(p, ":memory:", undefined, gaps);
    try {
      const prefix = [];
      for (const action of todo[n]) {
        const { actual, variants } = await run.apply(action);
        if (prefix.length === todo[n].length - 1) {
          for (const alternative of variants.slice(0, bounds.continuations)) todo.push([...prefix, alternative]);
        }
        prefix.push(actual);
      }
      const view = run.snapshot([]);
      if (view.done) continue;
      const at = prefix.at(-1).atMs;
      const command = view.pending.find(c => c.kind === target.operation && c.status === "Pending" &&
        same(c.payload, target.lost.request) && (!target.reply || c.safeUntilMs === null || c.safeUntilMs > at));
      if (command) return { prefix, command, at };
      if (prefix.length <= bounds.depth) {
        const next = run.actions(view, bounds);
        for (const action of next.slice(0, bounds.continuations)) todo.push([...prefix, action]);
      }
    } catch (error) {
      if (!rejects(error)) throw error;
      gaps.add("Old launch or input rejected");
    } finally { run.close(); }
  }
}

function snapshot(store, instance) {
  const frames = store.db.prepare("SELECT * FROM envelopes ORDER BY id").all();
  const frame = instance ? frames.find(f => f.id === instance) : frames[0];
  requireThat(frame && (instance || frames.length === 1), "Missing or ambiguous saved instance");
  const calls = store.db.prepare("SELECT * FROM outbox ORDER BY instance_id,attempt_id").all();
  const local = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_calls'").get()
    ? store.db.prepare("SELECT * FROM local_calls ORDER BY seq").all() : [];
  return { frame, frames, calls, local };
}

function command(row) {
  return { kind: row.kind, status: row.status, attemptId: row.attempt_id, claimGen: row.claim_gen,
    payload: JSON.parse(row.payload_json), readonly: !!row.readonly, timeoutMs: row.timeout_ms,
    safeUntilMs: row.safe_until_ms };
}

function observed(store, target, expected) {
  const { frame, calls } = snapshot(store, target.instance);
  requireThat(same(JSON.parse(frame.context_json), target.lost.context), "Stored context differs from model");
  const row = calls.find(c => c.attempt_id === expected.attemptId && c.instance_id === frame.id);
  requireThat(row && same(command(row), expected), "Stored command changed");
  return { id: frame.id, state: JSON.parse(frame.state_json).tag, version: frame.schema_ver };
}

function replay(p, path, target, cmd, at, baseline) {
  const { machine } = p;
  const store = new SqliteGammaStore({ dbPath: path, bootId: "reopened", nowMs: () => at });
  try {
    const image = () => snapshot(store, target.instance);
    linkCaller(p, store);
    const checkCaller = p.replayCaller && linkAssignment(p, store, target, cmd);
    if (!checkCaller) requireThat(!image().local.length, "Expected a checkpoint before local handoff");
    const { id } = observed(store, target, cmd);
    const { protocol } = machine;
    const { context, result, queue } = target.lost;
    const desired = baseline ? { accepted: true } : target.lost.after;
    const check = input => admission(() => protocol.command(input, context, queue));
    for (const row of image().calls) {
      if (!["Pending", "Dispatched"].includes(row.status)) continue;
      requireThat(row.instance_id === id, "Unexpected concurrent peer request");
      const test = check(command(row));
      const selected = row.attempt_id === cmd.attemptId && !result;
      requireThat(selected ? same(test, desired) : test.accepted, "Unexpected request rejection");
    }
    let prior = image();
    let response = admission(() => store.upgrade(machine));
    let event;
    if (result) {
      requireThat(response.accepted, "An earlier failure prevented reply delivery");
      observed(store, target, cmd);
      // This is a possible typed answer, never evidence of adapter behavior.
      protocol.reply(cmd.kind, result);
      const actual = admission(() => protocol.exchange(cmd.kind, cmd.payload, context, result, queue));
      requireThat(same(actual, desired), "Unexpected reply admission");
      if (cmd.status === "Pending") {
        store.claimPendingOutbox(id, at, protocol.command);
        cmd = { ...cmd, status: "Dispatched", claimGen: cmd.claimGen + 1 };
        observed(store, target, cmd);
      }
      event = { kind: cmd.kind + "::" + result.tag, attemptId: cmd.attemptId, claimGen: cmd.claimGen,
        ...(Object.hasOwn(result, "value") && { payload: result.value }) };
      protocol.event(event);
      const runner = createRunner(machine, store, { execEmit() {}, execSend() { throw new Error("Unexpected send"); } });
      prior = image();
      response = admission(() => {
        const delivery = runner.dispatch(id, event);
        requireThat(delivery.accepted && !delivery.duplicate && !delivery.deferred, "Reply was not accepted");
      });
      if (baseline) cmd = { ...cmd, status: "Settled" };
    }
    requireThat(same(response, desired), "Observed release outcome differs from direct admission");
    if (!baseline) requireThat(same(prior, image()), "Envelope, queue or outbox changed on rejection");
    const { state, version } = observed(store, target, cmd);
    const outcome = { ...response, state, version, status: cmd.status };
    if (checkCaller) outcome.caller = checkCaller();
    if (p.replayWriter) {
      const rows = image().local;
      requireThat(rows.length <= 1 && rows.every(r => r.caller === id && r.wait_tag === state &&
        r.operation === machine.local.operation && r.batch === null && r.answer_json === null),
        "Unexpected local handoff");
      outcome.queued = rows.map(r => ({ operation: r.operation, subject: JSON.parse(r.subject_json) }));
    }
    return { event, outcome };
  } finally { store.close(); }
}

async function trial(dir, pair, target, found, claimed, gaps) {
  const { at } = found;
  const prefix = [...found.prefix];
  const cmd = { ...found.command };
  if (claimed) {
    prefix.push({ atMs: at, claim: true });
    cmd.status = "Dispatched";
    cmd.claimGen++;
  }
  const files = ["seed", "previous", "candidate"].map(name => join(dir, name + ".sqlite"));
  if (found.run) await writeAssignment(found, files[0], claimed);
  else await writeCheckpoint(pair[0], files[0], prefix, gaps);
  const [before, after] = pair.map((p, index) => {
    copyFileSync(files[0], files[index + 1]);
    return replay(p, files[index + 1], target, cmd, at, index === 0);
  });
  requireThat(same(before.event, after.event), "Different reply identities");
  const message = before.event
    ? "The candidate rejects simulated " + before.event.kind + " and leaves the request " + after.outcome.status + "."
    : "The candidate rejects a saved " + cmd.status + " request for " + target.operation + " on startup.";
  return { message, phase: target.reply ? "reply" : "reopen", operation: target.operation, reply: target.reply,
    prefix, context: target.lost.context, command: cmd, ...(before.event && { event: before.event }),
    ...(found.run && { queue: found.queue, fromAssignedQueue: true }),
    ...(target.sampledReply && { sampledReply: true }),
    before: before.outcome, after: after.outcome };
}

export async function guardHistories(compiler, files, evidence, provenance, {peer}={}) {
  if (evidence?.status !== "loss") return;
  const gaps = new Set();
  const report = {
    status: "unverified", witnesses: [], bounds,
    scope: "Generated runners and local SQLite copies. A reply is a hypothetical typed adapter input. No host, service or delivery claim.",
  };
  const root = mkdtempSync(join(tmpdir(), "gamma-guard-history-"));
  try {
    const pair = await Promise.all(files.map(async file => program(compiler, file, await program(compiler, file))));
    requireThat(same(pair.map(p => p.info.digest), evidence.digests), "Build changed before guard history");
    const writer = pair[0].machine.local?.role === "writer";
    if (!writer && pair.some(p => p.machine.local)) {
      requireThat(pair.every(p => p.machine.local?.role === "task") && same(pair[0].machine.local, pair[1].machine.local),
        "A Writer requires an assigned caller queue");
      // Hold the actual previous peer fixed while changing only the task.
      pair[0] = await beforeHandoff(compiler, files[0], pair[0], peer);
      pair[1].replayWriter = pair[0].replayWriter;
      report.local = pair[0].info.local;
      report.scope += " The original Writer is bound on both copies. Stops before it processes a local call.";
    }
    const targets = evidence.checks.filter(c => c.status === "loss");
    const hints = provenance?.status==="analyzed" && same(provenance.digests,evidence.digests) ? provenance.checks : [];
    if (targets.length > bounds.targets) gaps.add("Target limit");
    const deadline = performance.now() + 5000;
    const samples = writer && await assignments(compiler, files[0], pair, report, targets, gaps, deadline, peer);
    for (const original of targets.slice(0, bounds.targets)) {
      let target = original;
      if (performance.now() > deadline) { gaps.add("Time limit"); break; }
      requireThat((target.lost.result?.tag ?? null) === target.reply && target.lost.before.accepted &&
        !target.lost.after.accepted, "Mismatched guard loss");
      if (["TimedOut", "Expired", "UncertainCrash"].includes(target.reply)) {
        gaps.add("Synthetic response " + target.reply);
        continue;
      }
      let found;
      const hint = hints.find(c=>c.operation===target.operation && c.reply===target.reply);
      if (writer) {
        const selected = assignedLoss(pair, original, samples, gaps);
        if (!selected) {
          if (hint?.status !== "preserved") gaps.add("No rejected assigned exchange for " + target.operation);
          continue;
        }
        ({ found, target } = selected);
      } else found = await prefixFor(pair[0], target, gaps);
      if (!writer && !found && performance.now()<deadline) {
        if (hint?.proposal) try {
          const lost = checkLossProposal(pair,target,hint.proposal);
          if (!same(lost,original.lost)) {
            target = {...original,lost};
            found = await prefixFor(pair[0],target,gaps);
          }
        } catch { gaps.add("The alternate request did not reproduce a rejection for "+target.operation); }
      }
      if (!found) { gaps.add("No exact old request in bounded search for " + target.operation); continue; }
      for (const claimed of [false, true]) {
        const attempt = () => trial(mkdtempSync(join(root, "trial-")), pair, target, found, claimed, gaps);
        try {
          const witness = await attempt();
          requireThat(same(witness, await attempt()), "Could not repeat exchange history");
          report.witnesses.push({ ...witness, replayed: true, ...(!writer && target!==original && {fromOldEquations:true}) });
        } catch (error) { gaps.add(error.message); }
      }
    }
    if (report.witnesses.length) report.status = "changed";
  } catch (error) { report.error = error.message; }
  finally { rmSync(root, { recursive: true, force: true }); }
  report.gaps = [...gaps];
  return report;
}

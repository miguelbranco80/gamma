// A witness for one changed scalar is not yet a history. Reach a
// checkpoint under the old rules. Reopen two copies, first under the old
// release and then under the candidate. Never seed a private state.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { starts } from "./decision-model.mjs";
import { same, requireThat } from "./load.mjs";
import { program, session } from "./upgrade-store.mjs";
import { compareCopies, defaults, writeCheckpoint } from "./upgrade.mjs";

const bounds = { ...defaults, prefixes: 16, depth: 3, trials: 24, histories: 6 };
const rejects = e => ["RefinementError", "ContractError", "ArithmeticError", "ProtocolError"].includes(e.name);

function trial(target, checkpoint, atMs) {
  const { event: kind, value } = target;
  const [route, tag] = kind.split("::");
  if (tag) {
    // Avoid guessing which answer belongs to which concurrent call.
    const [cmd, second] = checkpoint.pending;
    if (second || cmd?.kind !== route || cmd.status !== "Pending" ||
        ["TimedOut", "UncertainCrash", "Expired"].includes(tag)) return;
    return { phase:"reply", cmd, action:{ atMs, pump:true, replies:[{ tag, value }] } };
  }
  const action = { atMs, event:{ kind, payload:value } };
  if (checkpoint.defers.includes(kind) && checkpoint.deferred.length < bounds.replay)
    return { phase:"deferred", action };
  if (checkpoint.handles.includes(kind)) return { phase:"caller", action };
}

async function tryHistory(dir, path, pair, prefix, target, test, gaps) {
  const { action, cmd, phase } = test;
  const saved = phase === "deferred" ? [...prefix, action] : prefix;
  const suffix = phase === "deferred" ? [] : [action];
  await writeCheckpoint(pair[0], path, saved, gaps);
  const { before, change } = await compareCopies(dir, path, pair, action.atMs, suffix, bounds, gaps, true);
  if (change?.path !== "execution" || change.kind !== (suffix.length ? "continuation" : "migration") ||
      change.after?.error !== target.error || change.after.message !== target.message) return;
  if (phase === "deferred" && !same(before.deferred.at(-1), action.event)) return;
  if (phase === "caller" && (!before.delivery?.accepted || before.delivery.duplicate)) return;
  if (phase === "reply") {
    const [claim, second] = before.calls;
    if (second || claim?.kind !== cmd.kind || claim.attemptId !== cmd.attemptId ||
        claim.claimGen !== cmd.claimGen + 1 || !same(claim.payload, cmd.payload) ||
        before.pending.some(p => p.attemptId === cmd.attemptId)) return;
  }
  return { phase, event:target.event, value:target.value, name:target.name, prefix:saved, suffix, request:cmd,
    before:phase === "deferred" ? "reopened" : "accepted", after:change.after };
}

// Keep successful ordinary decisions as concrete input for another run.
// Exploring a branch uses a throwaway store and never alters the seed.
async function visit(p, prefix, gaps) {
  const run = session(p, ":memory:", undefined, gaps);
  try {
    const actual = [];
    for (const a of prefix) actual.push((await run.apply(a)).actual);
    const view = run.snapshot([]);
    if (view.done) return;
    const state = run.privateState().state;
    const source = p.machine.source.states[state.tag];
    return { ...view, actual, state, defers:source.defer, handles:Object.keys(source.on),
      next:prefix.length > bounds.depth ? [] : run.actions(view, bounds) };
  } finally { run.close(); }
}

async function search(dir, pair, report, targets, gaps) {
  const todo = [...starts([pair[0]], bounds)].map(t => [t]);
  const deadline = performance.now() + 5000;
  const seen = new Set(), hits = new Set();
  const budget = () => {
    if (hits.size === targets.length) return false;
    if (performance.now() > deadline) gaps.add("elapsed search time");
    if (report.trials >= bounds.trials) gaps.add("trials");
    if (report.witnesses.length >= bounds.histories) gaps.add("histories");
    return !["elapsed search time", "trials", "histories"].some(k => gaps.has(k));
  };
  let index = 0;
  for (; index < todo.length && index < bounds.prefixes && budget(); index++) {
    const prefix = todo[index], at = prefix.at(-1).atMs;
    let checkpoint;
    try { checkpoint = await visit(pair[0], prefix, gaps); }
    catch (e) {
      if (!rejects(e)) throw e;
      gaps.add("old prefix rejected");
      continue;
    }
    if (!checkpoint) continue;
    const { actual, state, deferred, pending, timers, next } = checkpoint;
    const key = JSON.stringify([actual[0], at, state, pending, timers, deferred]);
    if (seen.has(key)) continue;
    seen.add(key);
    report.checkpoints++;
    for (const target of targets) {
      if (!budget()) break;
      if (hits.has(target)) continue;
      const candidate = trial(target, checkpoint, at);
      if (!candidate) continue;
      const n = ++report.trials;
      let found;
      try {
        found = await tryHistory(dir, join(dir, n + ".sqlite"), pair, actual, target, candidate, gaps);
      } catch (e) {
        if (!rejects(e)) throw e;
        gaps.add("old execution rejected");
      }
      if (!found) continue;
      const replay = await tryHistory(dir, join(dir, "again-" + n + ".sqlite"), pair, actual, target, candidate, gaps);
      requireThat(same(found, replay), "Could not repeat a changed admission");
      report.witnesses.push({ ...found, state:state.tag, replayed:true });
      hits.add(target);
    }
    for (const action of next) if (todo.length < bounds.prefixes) todo.push([...actual, action]);
    else gaps.add("prefixes");
  }
}

export async function retainedValues(compiler, files, validators) {
  if (!validators?.digests || validators.status === "disagreement") return;
  const targets = validators.checks.flatMap(v => v.status === "loss" ? v.events.map(event => ({
    name:v.name, event, value:v.lost.value, error:v.lost.after.error, message:v.lost.after.message,
  })) : []);
  if (!targets.length) return;
  const report = { status:"unverified", bounds, targets:targets.length, checkpoints:0, trials:0, witnesses:[],
    scope:"Retest a lost primitive on old SQLite histories. Caller inputs and adapter replies are hypothetical. Original executable rules apply.",
    limits:"One old instance, no local peer. One pending request for reply probes. Finite prefixes and one suggested value per changed type." };
  const gaps = new Set();
  let dir;
  try {
    const pair = await Promise.all(files.map(async (file, i) => {
      const meta = await program(compiler, file);
      requireThat(meta.info.digest === validators.digests[i], "Changed build in admission search");
      requireThat(!meta.machine.local, "Local worker required");
      return program(compiler, file, meta);
    }));
    dir = mkdtempSync(join(tmpdir(), "gamma-retained-"));
    await search(dir, pair, report, targets, gaps);
    report.status = report.witnesses.length ? "changed" : "unreplayed";
  } catch (e) { report.error = e.message.slice(0, 240); }
  finally { if (dir) rmSync(dir, { recursive:true, force:true }); }
  report.gaps = [...gaps];
  return report;
}

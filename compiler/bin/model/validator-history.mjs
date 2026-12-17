// A witness for one changed scalar is not yet a history. Reach a
// checkpoint under the old rules. Reopen two copies, first under the old
// release and then under the candidate. Never seed a private state.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { channels, materialize, rejects } from "./validator-inputs.mjs";
import { starts } from "./decision-model.mjs";
import { same, requireThat } from "./load.mjs";
import { program, session } from "./upgrade-store.mjs";
import { compareCopies, defaults, writeCheckpoint } from "./upgrade.mjs";

const bounds = { ...defaults, searchMs: 5000, prefixes: 16, depth: 3, trials: 24, histories: 6, targets: 24, shapes: 512, nesting: 12 };

function trial({ event:kind }, checkpoint, atMs) {
  const [route, tag] = kind.split("::");
  if (tag) {
    // Avoid guessing which answer belongs to which concurrent call.
    const [cmd, second] = checkpoint.pending;
    if (second || cmd?.kind !== route || cmd.status !== "Pending" || !checkpoint.handles.includes(kind) ||
        (cmd.safeUntilMs !== null && cmd.safeUntilMs <= atMs) ||
        ["TimedOut", "UncertainCrash", "Expired"].includes(tag)) return;
    return { phase:"reply", cmd };
  }
  if (checkpoint.defers.includes(kind) && checkpoint.deferred.length < bounds.replay)
    return { phase:"deferred" };
  if (checkpoint.handles.includes(kind)) return { phase:"caller" };
}

async function tryHistory(dir, path, pair, prefix, target, test, gaps) {
  const { action, cmd, phase, payload } = test;
  const stored = phase === "context" || phase === "deferred";
  const saved = stored ? [...prefix, action] : prefix;
  const suffix = stored ? [] : [action];
  await writeCheckpoint(pair[0], path, saved, gaps);
  if (phase === "context") {
    const db = new DatabaseSync(path,{readOnly:true});
    try {
      const [row,other] = db.prepare("SELECT context_json FROM envelopes").all();
      if (!row || other || !same(JSON.parse(row.context_json),payload)) return;
    } finally { db.close(); }
  }
  const { before, change, state } = await compareCopies(dir, path, pair, action.atMs, suffix, bounds, gaps, true);
  if (change?.path !== "execution" || change.kind !== (suffix.length ? "continuation" : "migration") ||
      change.after?.error !== target.error || change.after.message !== target.message) return;
  if (phase === "deferred") {
    if (!same(before.deferred.at(-1),action.event)) return;
    // The candidate must be able to reopen the same checkpoint without
    // this last item. A pre-existing failure cannot be blamed on it.
    const base = path + ".base";
    await writeCheckpoint(pair[0],base,prefix,gaps);
    if ((await compareCopies(dir,base,pair,action.atMs,[],bounds,gaps,true)).change) return;
  }
  if (phase === "caller" && (!before.delivery?.accepted || before.delivery.duplicate)) return;
  if (phase === "reply") {
    const [claim, second] = before.calls;
    if (second || claim?.kind !== cmd.kind || claim.attemptId !== cmd.attemptId ||
        claim.claimGen !== cmd.claimGen + 1 || !same(claim.payload, cmd.payload) ||
        before.pending.some(p => p.attemptId === cmd.attemptId)) return;
  }
  return { phase, event:target.event, value:target.value, name:target.name, prefix:saved, suffix, request:cmd,
    ...(target.path !== target.event && {path:target.path,payload}),
    ...(phase === "context" && {state:state.state.tag}),
    before:stored ? "reopened" : "accepted", after:change.after };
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

async function search(dir, pair, report, targets, gaps, now) {
  const deadline = now() + bounds.searchMs;
  const seen = new Set(), hits = new Set();
  const budget = () => {
    if (hits.size === targets.length) return false;
    if (now() > deadline) gaps.add("elapsed search time");
    if (report.trials >= bounds.trials) gaps.add("trials");
    if (report.witnesses.length >= bounds.histories) gaps.add("histories");
    return !["elapsed search time", "trials", "histories"].some(k => gaps.has(k));
  };
  async function attempt(target, trial, prefix, state) {
    const n = ++report.trials;
    const input = materialize(pair,target,trial,prefix,bounds,gaps);
    if (!input) return;
    const test = { ...trial,...input };
    const run = name => tryHistory(dir,join(dir,name+n+".sqlite"),pair,prefix,target,test,gaps);
    let found;
    try { found = await run(""); }
    catch (e) {
      if (!rejects(e)) throw e;
      gaps.add("old execution rejected");
    }
    if (!found) return;
    requireThat(same(found,await run("again-")), "Could not repeat a changed admission");
    if (test.phase === "context") report.checkpoints++;
    report.witnesses.push({ state,...found,replayed:true });
    hits.add(target);
  }
  for (const target of targets) if (target.start && budget()) {
    await attempt(target,{phase:"context"},[]);
    hits.add(target); // A launch is independent of all later actions.
  }
  if (!budget()) return;
  let todo;
  try { todo = [...starts([pair[0]], bounds)].map(t => [t]); }
  catch (e) {
    if (!rejects(e) && !e.message.startsWith("No valid sample")) throw e;
    gaps.add("No ordinary old start");
    todo = [];
  }
  // If the candidate cannot reopen the usual context, try one scalar
  // accepted by both releases. Still use a fresh, guarded old launch.
  const shared = targets.find(t => t.start && t.common !== undefined);
  if (shared && !todo.some(([a]) => {
    try { pair[1].machine.protocol.context(pair[0].machine.extractContext(a.init)); return true; }
    catch (e) { if (!rejects(e)) throw e; return false; }
  })) {
    const seed = materialize(pair,shared,{phase:"context",shared:true},[],bounds,gaps);
    if (seed) todo = [[seed.action]];
  }
  const available = bounds.prefixes - report.checkpoints;
  let index = 0;
  for (; index < todo.length && index < available && budget(); index++) {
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
      if (candidate) await attempt(target,candidate,actual,state.tag);
    }
    for (const action of next) if (todo.length < available) todo.push([...actual, action]);
    else gaps.add("prefixes");
  }
}

// The elapsed budget limits exploration independently of the clocks
// replayed in the old programs and the bounds on witnesses and trials.
export async function retainedValues(compiler, files, validators, now = () => performance.now()) {
  if (!validators?.digests || validators.status === "disagreement") return;
  const losses = validators.checks.filter(v => v.status === "loss");
  if (!losses.length) return;
  const report = { status:"unverified", bounds, targets:0, checkpoints:0, trials:0, witnesses:[],
    scope:"Retest a lost primitive in complete caller, reply and immutable context values on old SQLite histories. Caller inputs and adapter replies are hypothetical. Original executable rules apply.",
    limits:"One old instance, no local peer. One pending request for reply probes. Finite prefixes, one suggested value per changed type and single-entry collections. Only persisted launch context is targeted. No seeded private states." };
  const gaps = new Set();
  let dir;
  try {
    const pair = await Promise.all(files.map(async (file, i) => {
      const meta = await program(compiler, file);
      requireThat(meta.info.digest === validators.digests[i], "Changed build in admission search");
      requireThat(!meta.machine.local, "Local worker required");
      return program(compiler, file, meta);
    }));
    pair[0].onSampleTrap = e => gaps.add("Skipped a generated example. " + e.message);
    const targets = channels(pair[0],losses,bounds,gaps);
    report.targets = targets.length;
    if (!targets.length) gaps.add("No supported retained input");
    dir = mkdtempSync(join(tmpdir(), "gamma-retained-"));
    await search(dir, pair, report, targets, gaps, now);
    report.status = report.witnesses.length ? "changed" : "unreplayed";
  } catch (e) { report.error = e.message.slice(0, 240); }
  finally { if (dir) rmSync(dir, { recursive:true, force:true }); }
  report.gaps = [...gaps];
  return report;
}

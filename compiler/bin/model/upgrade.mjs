// Differential release samples. Build each checkpoint with the old machine,
// close SQLite, then reopen two copies under different releases. The new
// program never creates a fresh instance during this comparison.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArithmeticError, ContractError, ProtocolError, RefinementError, sameValue } from "../../../runtime/src/index.ts";
import { delta } from "./compare.mjs";
import { starts } from "./decision-model.mjs";
import { requireThat } from "./load.mjs";
import { ExtraCall, NoPartial, program, session } from "./upgrade-store.mjs";

export const defaults = {
  arguments: 2, payloads: 2, prefixes: 12, interruptions: 6, depth: 4, continuations: 6, suffixDepth: 2,
  replay: 2, elapsedMs: 30 * 86400000,
};
const maximum = {
  arguments: 8, payloads: 4, prefixes: 64, interruptions: 24, depth: 12, continuations: 24, suffixDepth: 6,
  replay: 8, elapsedMs: Number.MAX_SAFE_INTEGER,
};

function options(settings) {
  for (const [name, n] of Object.entries(settings)) {
    const min = ["elapsedMs", "replay", "depth", "interruptions"].includes(name) ? 0 : 1;
    requireThat(Object.hasOwn(maximum, name) && Number.isSafeInteger(n) && n >= min && n <= maximum[name],
      "Invalid upgrade sample bound " + name);
  }
  return { ...defaults, ...settings };
}

export async function writeCheckpoint(p, path, prefix, gaps) {
  const old = session(p, path, undefined, gaps);
  try {
    for (const step of prefix) await old.apply(step);
  } finally { old.close(); }
  // SQLite checkpoints the WAL on closing the last connection. Never copy
  // an incomplete file or reuse a previously opened destination.
  requireThat(!statSync(path + "-wal", { throwIfNoEntry: false })?.size, "Unflushed checkpoint");
}

function failure(error, original, candidate) {
  const calls = delta(original.calls(), candidate.calls(), "calls");
  if (error instanceof ExtraCall && calls) return calls;
  if (error instanceof ArithmeticError || error instanceof ContractError ||
      error instanceof ProtocolError || error instanceof RefinementError ||
      /^(Migration would strand |Saved terminal flag |No migrate\(\) defined)/.test(error.message)) {
    return calls ?? { path: "execution", before: "accepted", after: { error: error.name, message: error.message } };
  }
  // A missing tool, bug in the sampler or SQLite failure is inconclusive.
  throw error;
}

export async function compareCopies(dir, seed, pair, at, requested, bounds, gaps, replay = false) {
  const copies = mkdtempSync(join(dir, "twins-"));
  const runs = [];
  const views = pair[0].info.views;
  try {
    for (const [i, p] of pair.entries()) {
      const path = join(copies, i + ".sqlite");
      copyFileSync(seed, path);
      runs.push(session(p, path, at, gaps));
    }
    const [old, candidate] = runs;
    const suffix = [];
    let before, handled = false, variants = [];
    for (let index = -1; index < requested.length; index++) {
      if (index < 0) old.reopen();
      else {
        handled = old.handles(requested[index]);
        const result = await old.apply(requested[index], !replay && index === requested.length - 1);
        if (requested[index].replies) {
          requireThat(requested[index].replies.length === old.calls().length, "Old pump changed during replay");
        }
        if (!replay) variants = result.variants;
        suffix.push(result.actual);
      }
      before = old.snapshot(views);
      let change, after;
      try {
        if (index < 0) candidate.reopen();
        else await candidate.apply(suffix[index]); // exact old replies, in claim order
        after = candidate.snapshot(views);
        change = delta(before, after);
      } catch (e) { change = failure(e, old, candidate); }
      if (change) {
        const [_, area, item] = /^(pending|calls|emits)\[(\d+)\]/.exec(change.path) ?? [];
        if (area) {
          change.operation = (before[area]?.[item] ?? after?.[area]?.[item] ?? candidate.calls()[item])?.kind;
        }
        return {
          before, handled, state: old.privateState(),
          change: { kind: index < 0 ? "migration" : "continuation", ...change, suffix },
        };
      }
    }
    return {
      suffix, variants, before, handled, state: old.privateState(),
      actions: replay ? [] : old.actions(before, bounds),
    };
  } finally {
    for (const run of runs) run.close();
    rmSync(copies, { recursive: true, force: true });
  }
}

export function continueAfter(paths,j,branch,bounds,gaps) {
  const { suffix, variants, actions } = branch;
  const more = variants.map(alt => [...suffix.slice(0, -1), alt]);
  // Try an alternative reply or equality substitution before races
  // and ignored inputs spend the entire continuation allowance.
  paths.splice(j + 1, 0, ...more.splice(0, 2));
  paths.push(...more);
  if (suffix.length < bounds.suffixDepth) {
    for (const step of actions) paths.push([...suffix, step]);
  } else if (actions.length) gaps.add("suffixDepth");
}

// Reuse answers from one ordinary round. Give each claim a turn to
// finish first. Only an ordinary reply can arrive at handoff time.
function* interruptions(branch) {
  const { calls } = branch.before;
  if (calls.length !== 2) return;
  const [{ atMs, replies }] = branch.suffix;
  const choices = [replies, ...branch.variants.map(v => v.replies)];
  const options = calls.map((_, i) => choices.map(pair => pair[i]).filter((reply, n) =>
    reply.tag !== "TimedOut" && (!n || !sameValue(reply, replies[i]))));
  for (let n = 0; n < Math.max(...options.map(xs => xs.length)); n++) {
    for (const [i, values] of options.entries()) {
      if (values[n]) yield { atMs, partial: {
        settled: calls[i], reply: values[n], outstanding: calls[1-i],
      } };
    }
  }
}

async function search(dir, pair, bounds, explored, gaps, states) {
  const [old] = pair;
  const initial = [...starts([old], bounds)];
  const todo = initial.map(init => [init]);
  // Preserve the original prefix budget and order. Interrupted rounds
  // draw from a separate small allowance after the ordinary search.
  const extra = [];
  const seen = new Set();
  let priority = Math.floor(bounds.prefixes / 4);
  const deadline = performance.now() + 20_000;
  function budget() {
    requireThat(performance.now() < deadline, "Upgrade sampling exceeded 20 seconds");
  }
  for (let i = 0; i < todo.length || extra.length; i++) {
    budget();
    const full = explored.checkpoints >= bounds.prefixes;
    if (full && i < todo.length) gaps.add("prefixes");
    const prefix = !full && i < todo.length ? todo[i] : extra.shift();
    if (!prefix) break;
    const at = prefix.at(-1).atMs;
    const seed = join(dir, "saved-" + i + ".sqlite");
    try { await writeCheckpoint(old, seed, prefix, gaps); }
    catch (e) {
      if (!(e instanceof NoPartial)) throw e;
      gaps.add(e.message);
      continue;
    }
    const inspect = suffix => compareCopies(dir, seed, pair, at, suffix, bounds, gaps);
    const checkpoint = await inspect([]);
    const { before, state: saved } = checkpoint;
    const fingerprint = JSON.stringify([prefix[0], at, saved, before.pending, before.timers, before.deferred]);
    if (!checkpoint.change && seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    states.add(saved.state.tag);
    explored.checkpoints++;
    explored.starts += Number(prefix.length === 1);
    explored.terminal += Number(before.done);
    explored.pending += Number(before.pending.length > 0);
    explored.timers += Number(before.timers.length > 0);
    explored.deferred += Number(before.deferred.length > 0);
    const claimed = !!prefix.at(-1).claim;
    const partial = !!prefix.at(-1).partial;
    explored.claimed += Number(claimed);
    explored.interrupted += Number(partial);
    if (checkpoint.change) return { ...checkpoint.change, prefix };
    const extend = step => {
      if (claimed || partial) return; // interruption is immediately followed by a reboot
      if (prefix.length - 1 >= bounds.depth) { gaps.add("depth"); return; }
      const next = [...prefix, step];
      if (step.partial) {
        if (extra.length < bounds.interruptions) extra.push(next);
        else gaps.add("interruptions");
      } else if (step.probe && priority > 0) {
        priority--;
        todo.splice(i + 1, 0, next);
      } else todo.push(next);
    };
    if (before.pending.some(r => r.status === "Pending")) extend({ atMs: at, claim: true });
    const paths = checkpoint.actions.map(step => [step]);
    for (let j = 0; j < paths.length; j++) {
      budget();
      if (j >= bounds.continuations) { gaps.add("continuations"); break; }
      const branch = await inspect(paths[j]);
      explored.continuations++;
      explored.handled += Number(branch.handled);
      if (paths[j].at(-1).probe) explored.probes++;
      if (branch.change) return { ...branch.change, prefix };
      if (branch.suffix.length === 1) {
        extend(branch.suffix[0]);
        if (!claimed && !partial && before.pending.length === 2 && paths[j][0].pump &&
            !paths[j][0].replies && paths[j][0].atMs === at && !before.timers.some(t => t.dueAtMs <= at)) {
          for (const step of interruptions(branch)) extend(step);
        }
      }
      continueAfter(paths,j,branch,bounds,gaps);
    }
  }
}

export async function upgrade(compiler, files, settings = {}) {
  const explored = { starts: 0, checkpoints: 0, terminal: 0, pending: 0, claimed: 0, interrupted: 0, timers: 0, deferred: 0, continuations: 0, handled: 0, probes: 0 };
  const report = {
    schema: 1, status: "unverified", proven: [], explored,
    scope: "Old SQLite checkpoints, old public views, active work and sampled continuations. Runtime guards retained.",
    limits: ["One fresh old instance per trace, generated values, bounded paths and synchronous synthetic replies.",
      "Samples ordinary pump boundaries, whole batches claimed before reboot and one ordinary reply among two simultaneous calls.",
      "No external adapters, local peers, real outages, parallel workers or general equivalence."],
  };
  const gaps = new Set(), states = new Set();
  let dir;
  try {
    report.bounds = options(settings);
    requireThat(Array.isArray(files) && files.length === 2 && files.every(file => typeof file === "string"),
      "Expected two Gamma sources");
    const pair = await Promise.all(files.map(file => program(compiler, file)));
    [report.before, report.after] = pair.map(p => p.info);
    const check = spawnSync(compiler, ["compat", ...files, "--json"], { encoding: "utf8", timeout: 20000 });
    if (check.error) throw check.error;
    const compatible = JSON.parse(check.stdout);
    requireThat(compatible.status !== "unverified",
      "Saved protocol unverified. " + compatible.diagnostics[0]?.message);
    requireThat(check.status === 0 && compatible.status === "compatible",
      "Incompatible saved protocol. Run gamma compat before upgrade sampling.");
    requireThat(pair.every(p => !p.machine.local), "Live checkpoints with a local peer are unsupported");
    dir = mkdtempSync(join(tmpdir(), "gamma-upgrade-"));
    const found = await search(dir, pair, report.bounds, explored, gaps, states);
    const tags = [...Object.keys(pair[0].machine.source.states), ...pair[0].machine.terminalTags];
    report.unvisitedStates = [...new Set(tags)].filter(tag => !states.has(tag));
    if (found) {
      // Rebuild with the ordinary runtime (no layout bridge) and create
      // a second database from scratch. No new inputs are generated here.
      const plain = await Promise.all(files.map((file, i) => program(compiler, file, pair[i])));
      const { prefix, ...expected } = found;
      const seed = join(dir, "confirm.sqlite");
      await writeCheckpoint(plain[0], seed, prefix, gaps);
      const replay = await compareCopies(dir, seed, plain, prefix.at(-1).atMs, found.suffix, report.bounds, gaps, true);
      requireThat(sameValue(expected, replay.change), "Reported upgrade change did not replay");
      report.change = { ...found, replayed: true };
      report.status = "changed";
    } else {
      requireThat(explored.handled > 0, "No post-restart continuation reached a handler, buffer or pump");
      report.status = "sampled";
    }
  } catch (e) { report.error = e.message; }
  finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
  report.uncovered = [...gaps];
  return report;
}

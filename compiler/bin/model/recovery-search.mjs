import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { json, requireThat } from "./load.mjs";
import { inputs, load, session } from "./recovery.mjs";

export const bounds = { arguments: 3, prefixes: 96, depth: 8, crashes: 20, recoveryPrefixes: 96, recoveryDepth: 8 };

// This is a search heuristic, never a proof of equivalent futures. In
// particular we merge paths differing in attempt IDs or repeat counts.
function frame({ state, work, timers, buffered, writes, nowMs }) {
  return JSON.stringify([state, work.map(w => [w.status, w.kind, w.payload, w.safeUntilMs]),
    timers.map(t => [t.name, t.dueAtMs]), buffered, writes.map(w => [w.kind, w.payload]), nowMs]);
}

async function replay(run, path, enqueue) {
  for (const [i, a] of path.entries()) {
    const variants = await run.apply(a);
    if (i === path.length - 1) for (const alt of variants) enqueue([...path.slice(0, -1), alt]);
  }
}

async function discover(p, samples, gaps) {
  const targets = new Map();
  const reached = new Set();
  const queue = samples.map(args => ({ args, path: [] }));
  let cursor = 0, probeBudget = Math.floor(bounds.prefixes / 4);
  for (; cursor < queue.length && cursor < bounds.prefixes; cursor++) {
    const { args, path } = queue[cursor];
    const enqueue = path => {
      // Try equality substitutions before the discovery queue fills with
      // equivalent retries. Give the resulting work a chance to run too.
      const rare = path.at(-1).probe || (!path.at(-1).event && path.slice(-4).some(a => a.probe));
      if (rare && probeBudget > 0) {
        probeBudget--;
        queue.splice(cursor + 1, 0, { args, path });
      } else queue.push({ args, path });
    };
    let index = 0;
    const run = session(p, {
      gaps,
      hit(cut, { state, kind }) {
        index++;
        // Take the first prefix per state, operation and moment of loss.
        const key = JSON.stringify([cut, state, kind.split("::")[0]]);
        if (!targets.has(key)) targets.set(key, { args, path, index, cut, kind, state });
      },
    });
    try {
      run.start(args);
      await replay(run, path, enqueue);
      const key = JSON.stringify([args, frame(run.saved())]);
      if (reached.has(key)) continue;
      reached.add(key);
      for (const action of run.actions(path.length)) {
        if (path.length === bounds.depth) gaps.add("Discovery reached its step limit");
        else enqueue([...path, action]);
      }
    } finally { run.close(); }
  }
  if (cursor < queue.length) gaps.add("Discovery stopped with " + (queue.length - cursor) + " queued prefixes");
  const cases = [...targets.values()];
  // Keep the actual send interruptions ahead of repeated caller checks
  // on larger machines that exhaust the process budget.
  const priority = c => c.cut === "created" ? 0 : c.cut === "read-in-flight" || c.cut.endsWith("-write") ? 1 : 2;
  if (cases.length > bounds.crashes) cases.sort((a, b) => priority(a) - priority(b));
  if (cases.length > bounds.crashes) gaps.add((cases.length - bounds.crashes) + " crash points beyond the limit");
  return { prefixes: cursor, sites: cases.length, cases: cases.slice(0, bounds.crashes),
    equalityProbes: queue.slice(0, cursor).filter(({ path }) => path.at(-1)?.probe).length };
}

function crash(compiler, file, digest, dir, target) {
  const child = fileURLToPath(new URL("./recover-worker.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", child], {
    timeout: 30000, encoding: "utf8", input: JSON.stringify({ compiler, file, digest, dir, target }),
  });
  if (result.error) throw result.error;
  requireThat(result.signal === "SIGKILL", result.stderr.trim() || "Worker did not die at the chosen crash point");
  return json(join(dir, "checkpoint.json"));
}

// Copy only after the worker is dead. SQLite rebuilds its shared-memory
// index on open. Every branch starts with the same uncheckpointed WAL.
function copyImage(from, to) {
  mkdirSync(to);
  for (const base of ["gamma.sqlite", "peer.sqlite"]) {
    copyFileSync(join(from, base), join(to, base));
    if (existsSync(join(from, base + "-wal"))) copyFileSync(join(from, base + "-wal"), join(to, base + "-wal"));
  }
}

async function recover(p, root, restart, gaps) {
  const queue = [[]], seen = new Set(), outcomes = [];
  let cursor = 0, checks = [], transportCopy, redelivered;
  for (; cursor < queue.length && cursor < bounds.recoveryPrefixes; cursor++) {
    const dir = join(root, "trial-" + cursor);
    copyImage(root, dir);
    const run = session(p, { dir, restart, gaps });
    try {
      redelivered = run.start();
      const path = queue[cursor];
      await replay(run, path, alt => queue.push(alt));
      if (run.checks.length) checks = run.checks;
      // Identical saved states reached after a timeout and an ordinary
      // answer can imply different assumptions about the recipient.
      const uncertain = [...new Set(run.trace.map(s => s.event)
        .filter(e => e?.endsWith("::TimedOut") || e?.endsWith("::UncertainCrash")))];
      const saved = run.saved(), key = JSON.stringify([frame(saved), uncertain]);
      const actions = run.actions();
      const reason = p.machine.terminalTags.has(saved.state.tag) ? "terminal"
        : !actions.length ? "waiting"
        : run.trace.some(s => s.repeat) ? "repeat"
        : seen.has(key) ? "similar frame"
        : path.length === bounds.recoveryDepth ? "depth limit" : undefined;
      seen.add(key);
      if (reason) outcomes.push({ reason, trace: run.trace, ...saved });
      else for (const a of actions) queue.push([...path, a]);
      if (!path.length && restart.cut === "after-write") transportCopy = run.transportCopy();
    } finally { run.close(); }
  }
  if (cursor < queue.length) gaps.add("Recovery reached its prefix limit");
  if (outcomes.some(o => o.reason === "depth limit")) gaps.add("Recovery reached its step limit");
  requireThat(!restart.redeliver.length || checks.length, "No redelivery was checked");
  return { prefixes: cursor, checks, outcomes, transportCopy, redelivered };
}

export async function experiment(compiler, file, report) {
  const p = await load(compiler, file);
  const gaps = new Set();
  report.program = p.machine.name;
  report.compiled = p.digest;
  report.arguments = inputs(p, bounds.arguments);
  report.bounds = bounds;
  const discovery = await load(compiler, file, true);
  requireThat(discovery.digest === p.digest, "Program changed during discovery");
  const { prefixes, sites, cases, equalityProbes } = await discover(discovery, report.arguments, gaps);
  report.discovery = { prefixes, sites, equalityProbes };
  report.cases = [];
  for (const target of cases) {
    const dir = mkdtempSync(join(tmpdir(), "gamma-recover-"));
    const row = { args: target.args, cut: target.cut, kind: target.kind, state: target.state };
    report.cases.push(row);
    try {
      const restart = crash(compiler, file, p.digest, dir, target);
      Object.assign(row, { prefix: restart.trace, saved: restart.saved, machineDigest: restart.machineDigest,
        interrupted: restart.claim });
      row.recovery = await recover(p, dir, restart, gaps);
      if (row.cut === "input-committed") {
        const rollback = report.cases.find(c => c.state === row.state && c.kind === row.kind && c.cut === "before-input-commit");
        requireThat(rollback?.recovery.redelivered === row.machineDigest,
          "Retry after rollback did not reproduce the committed rows for " + row.kind);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const sent = new Set(report.cases.map(c => c.interrupted?.kind));
  const inputsTested = new Set(report.cases.filter(c => c.cut === "input-committed").map(c => c.kind));
  for (const [kind, op] of Object.entries(p.layout.operations)) {
    if (op.mode === "emit") gaps.add(kind + " is an emit, outside durable delivery");
    else if (!sent.has(kind)) gaps.add("No interrupted send for " + kind);
  }
  for (const event of p.machine.inputs.events) if (!inputsTested.has(event)) gaps.add("No committed input replay for " + event);
  const observed = new Set();
  for (const row of report.cases) {
    for (const step of row.prefix) if (step.event) observed.add(step.event);
    for (const end of row.recovery.outcomes) for (const step of end.trace) if (step.event) observed.add(step.event);
  }
  for (const event of [...p.machine.inputs.timers, ...p.machine.inputs.replies]) {
    if (!observed.has(event)) gaps.add("No recorded transition for " + event);
  }
  report.gaps = [...gaps];
  report.crashes = report.cases.length;
  report.redeliveries = report.cases.reduce((n, c) => n + c.recovery.checks.length, 0);
  // The forced transport copy is outside every program execution.
  // Keep one example per repeated operation, preferring a lost write reply.
  const examples = new Map();
  for (const [i, row] of report.cases.entries()) {
    for (const [j, outcome] of row.recovery.outcomes.entries()) {
      for (const [k, step] of outcome.trace.entries()) {
        if (!step.repeat) continue;
        const witness = { operation: step.send, caseIndex: i, outcomeIndex: j, stepIndex: k };
        const previous = examples.get(step.send);
        // Prefer a directly interrupted write, then a path requiring
        // fewer invented service answers. A timeout alone may suffice.
        function score(w) {
          const c = report.cases[w.caseIndex];
          const prefix = c.recovery.outcomes[w.outcomeIndex].trace.slice(0, w.stepIndex);
          const indirect = c.cut !== "after-write" || c.kind !== step.send;
          return Number(indirect) * (bounds.recoveryDepth + 1) +
            prefix.filter(s => s.event?.includes("::") && !/::(TimedOut|UncertainCrash|Expired)$/.test(s.event)).length;
        }
        if (!previous || score(witness) < score(previous)) examples.set(step.send, witness);
      }
    }
  }
  report.programRepeats = [...examples.values()];
}

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { json, methodOf, requireThat, same } from "./load.mjs";
import { inputs, load, session } from "./recovery.mjs";
import { validateSettlements } from "./recovery-settlements.mjs";
import { checkBodies } from "./recovery-bodies.mjs";
import { retiredWrites } from "./retired-writes.mjs";
import { extraCrashes } from "./reply-crashes.mjs";
import { callerCrashes } from "./caller-crashes.mjs";
import { fifoCrashes, recoverFifo } from "./recovery-fifo.mjs";
import { dispatchSummary } from "./recovery-dispatch.mjs";

export const bounds = { arguments: 3, prefixes: 96, depth: 8, crashes: 20, recoveryPrefixes: 96, recoveryDepth: 8, resumePrefixes: 16, echoPrefixes: 16, followPrefixes: 8 };

export function checkOriginal(recovery,c) {
  // Extra examples have their own independently recorded start. Even
  // another valid start from this run cannot substitute for that one.
  requireThat([c.fromReply,c.fromCaller,c.fromFifo].filter(x=>x!==undefined).length<=1,
    "Ambiguous original recovery input");
  if (c.fromFifo!==undefined || c.recovery?.outcomes?.some(o=>o.fifo)) {
    const start=recovery.discovery?.bufferedReads?.find(a=>a.id===c.fromFifo);
    requireThat(start && c.cut==="read-in-flight" && c.saved.buffered===2 && same(start.args,c.args) &&
      same(start.earlier,c.prefix.filter(t=>t.input).map(t=>t.input)),
      "Missing the original buffered read inputs");
    return;
  }
  const original = c.fromCaller!==undefined ?
    recovery.discovery?.callerPaths?.starts?.some(a => a.id===c.fromCaller && same(a.args,c.args)) :
    c.fromReply!==undefined ?
    recovery.discovery?.replyPaths?.starts?.some(a => a.id===c.fromReply && same(a.args,c.args)) :
    recovery.arguments.some(a => same(a,c.args));
  requireThat(original, "Missing the original recovery input");
}

// This is a search heuristic, never a proof of equivalent futures. In
// particular we merge paths differing in attempt IDs or repeat counts.
function frame({ state, local, work, timers, buffered, writes, nowMs }) {
  return JSON.stringify([state, local?.map(c => [c.subject, c.writer?.state, c.answer]),
    work.map(w => [w.instanceId, w.status, w.kind, w.payload, w.readonly, w.timeoutMs, w.safeUntilMs]),
    timers.map(t => [t.instanceId, t.name, t.dueAtMs]), buffered, writes.map(w => [w.kind, w.payload]), nowMs]);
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
      const next = path.at(-1);
      const rare = next.probe || (!next.event && path.slice(-4).some(a => a.probe)) ||
        next.flush || (next.instanceId && !next.replies);
      if (rare && probeBudget > 0) {
        probeBudget--;
        queue.splice(cursor + 1, 0, { args, path });
      } else queue.push({ args, path });
    };
    let index = 0;
    const run = session(p, {
      gaps,
      hit(cut, { state, kind, machine, instanceId, sibling }) {
        index++;
        // Later positions within one concurrent batch can leave different
        // recipient records, even if the operation and handler are identical.
        const slot = cut.endsWith("-write") ? sibling ?? 0 : 0;
        const key = JSON.stringify([cut, machine, state, kind.split("::")[0], slot]);
        if (!targets.has(key)) targets.set(key, { args, path, index, cut, kind, state, machine, instanceId, slot });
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
  const priority = c => c.slot ? 3 : c.cut === "created" ? 0 : c.cut === "read-in-flight" || c.cut.endsWith("-write") ||
    c.cut.includes("local-commit") || c.cut.includes("assign") ? 1 : 2;
  if (cases.length > bounds.crashes) cases.sort((a, b) => priority(a) - priority(b));
  if (cases.length > bounds.crashes) gaps.add((cases.length - bounds.crashes) + " crash points beyond the limit");
  return { prefixes: cursor, sites: cases.length, cases: cases.slice(0, bounds.crashes),
    equalityProbes: queue.slice(0, cursor).filter(({ path }) => path.at(-1)?.probe).length };
}

function crash(compiler, file, { peerFile, digest }, dir, target, restart) {
  const child = fileURLToPath(new URL("./recover-worker.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", child], {
    timeout: 30000, encoding: "utf8", input: JSON.stringify({ compiler, file, peerFile, digest, dir, target, restart }),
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

async function recover(p, root, restart, gaps, observe) {
  const queue = [[]], resumes = [], echoes = [], follows = [], receipts = [], outcomes = [], tried = new Set();
  let checks = [], transportCopy, redelivered;
  async function trial(path, paths, seen, index) {
    const dir = join(root, "trial-" + index);
    copyImage(root, dir);
    // Optional bench observer. Keep the exact replay path and the
    // worker's interruption index, including all earlier pump boundaries.
    let boundary = 0;
    const hit = observe && ((cut, info) => observe(cut, info, path, ++boundary, run));
    const run = session(p, { dir, restart, gaps, hit });
    try {
      redelivered = run.start();
      await replay(run, path, alt => {
        if (paths === echoes || paths === follows || paths === receipts) return; // keep ordinary first answers for these probes
        const last = alt.at(-1);
        if (!last.echo) return paths.push(alt);
        const key = JSON.stringify([last.echo,last.replies]);
        if (paths === queue && !tried.has(key)) { tried.add(key); echoes.push(alt); }
      });
      // Only a single immediate recovery pump. Save these alternatives
      // until all ordinary, nested scalar and repeat probes have run.
      if (!observe && paths === queue && path.length === 1 && !path[0].replies)
        for (const probe of run.receipts()) receipts.push([{ ...path[0], ...probe }]);
      if (paths === receipts) requireThat(same(checks,run.checks), "Different duplicate checks on receipt replay");
      else if (run.checks.length) checks = run.checks;
      // Identical saved states reached after a timeout and an ordinary
      // answer can imply different assumptions about the recipient.
      const uncertain = [...new Set(run.trace.map(s => s.event)
        .filter(e => e?.endsWith("::TimedOut") || e?.endsWith("::UncertainCrash")))];
      const saved = run.saved(), key = JSON.stringify([frame(saved), uncertain]);
      const actions = run.actions();
      const echoed = paths === echoes ? run.trace.findIndex(t => t.nestedEcho) : -1;
      const reason = p.machine.terminalTags.has(saved.state.tag) ? "terminal"
        : echoed >= 0 && run.trace.slice(echoed+1).some(t => t.send === restart.claim.kind)
          ? "write observed"
        : !actions.length ? "waiting"
        : paths === receipts ? "after lookup"
        : run.trace.some(s => s.repeat) ? "repeat"
        : seen.has(key) ? "similar frame"
        : path.length === bounds.recoveryDepth ? "depth limit" : undefined;
      seen.add(key);
      if (reason) {
        const outcome = { reason, trace: run.trace, ...saved, interruptedRow:run.interruptedRow() };
        const late = run.held?.finish(outcome);
        if (late) outcome.delayedOriginal = late;
        outcomes.push(outcome);
        // Retain the waiting outcome. On separate cold copies, try one
        // fresh caller after a lost write reply. Use a new ID outside the
        // discovery sequence and never displace the ordinary recovery queue.
        if (paths === receipts) outcome.receipt = path[0].receipt;
        else if (paths === echoes) outcome.echo = path.find(a => a.echo).echo;
        else if (paths === resumes) outcome.resumed = true;
        else if (paths === follows) outcome.followedRepeat = true;
        // A repeated write may itself time out. Keep the first stop as
        // evidence, then on another cold image run one more pump to see
        // what the resulting handler actually dispatched.
        else if (reason === "repeat" && restart.cut === "after-write" && path.length < bounds.recoveryDepth &&
            saved.work.some(w => w.status === "Pending") &&
            run.trace.some(t => t.repeat && t.send === restart.claim.kind &&
              (t.instanceId ?? "sample") === restart.claim.instanceId)) {
          for (const a of actions) if (!a.event && !a.flush) follows.push([...path,a]);
        }
        else if (reason === "waiting" && !p.local && restart.cut === "after-write" &&
            path.length < bounds.recoveryDepth && uncertain.includes(restart.claim.kind + "::UncertainCrash")) {
          for (const a of run.actions(restart.repeated ? "resume-2" : "resume", true)) if (a.event) resumes.push([...path, a]);
        }
      } else for (const a of actions) paths.push([...path, a]);
      if (!path.length && restart.cut === "after-write") transportCopy = run.transportCopy();
    } finally { run.close(); }
  }
  async function explore(paths, limit, label) {
    const seen = new Set();
    let cursor = 0;
    for (; cursor < paths.length && cursor < limit; cursor++)
      await trial(paths[cursor], paths, seen, label + cursor);
    if (cursor < paths.length) gaps.add((paths === queue ? "Recovery" : paths === echoes ? "Nested echo"
      : paths === receipts ? "Receipt echo" : paths === follows ? "Repeat follow-up" : "Fresh caller")
      + " reached its prefix limit");
    return cursor;
  }
  const prefixes = await explore(queue, bounds.recoveryPrefixes, "");
  const resumedPrefixes = await explore(resumes, bounds.resumePrefixes, "resume-");
  const echoPrefixes = await explore(echoes, bounds.echoPrefixes, "echo-");
  const followPrefixes = await explore(follows, bounds.followPrefixes, "follow-");
  const receiptPrefixes = await explore(receipts, bounds.echoPrefixes-echoPrefixes, "receipt-");
  if (outcomes.some(o => o.reason === "depth limit")) gaps.add("Recovery reached its step limit");
  requireThat(!restart.redeliver.length || checks.length, "No redelivery was checked");
  return { prefixes, resumedPrefixes, echoPrefixes, followPrefixes, ...(receiptPrefixes && {receiptPrefixes}),
    checks, outcomes, transportCopy, redelivered };
}

// Also used by the repeated failure experiment.
export { discover, crash, copyImage, recover };

export async function experiment(compiler, file, report, peerFile) {
  const p = await load(compiler, file, false, peerFile);
  const gaps = new Set(p.gaps);
  report.program = p.writer?.file === file ? p.writer.machine.name : p.machine.name;
  if (p.local) report.local = p.local;
  report.compiled = p.digest;
  report.arguments = inputs(p, bounds.arguments);
  report.bounds = bounds;
  const discovery = await load(compiler, file, true, p.peerFile);
  requireThat(discovery.digest === p.digest, "Program changed during discovery");
  const { prefixes, sites, cases, equalityProbes } = await discover(discovery, report.arguments, gaps);
  report.discovery = { prefixes, sites, equalityProbes };
  const more = await extraCrashes(compiler,file,p,cases,bounds,gaps);
  if (more) report.discovery.replyPaths = more;
  const callers = await callerCrashes(compiler,file,p,cases,bounds,gaps);
  if (callers) report.discovery.callerPaths = callers;
  const pairs = await fifoCrashes(compiler,file,p,cases,bounds,gaps);
  if (pairs.length) {
    report.discovery.bufferedReads = pairs.map(([{trial}],id)=>({
      id,args:structuredClone(trial.inputs[0].init),earlier:trial.inputs.slice(1,3).map(i=>structuredClone(i.event)),
    }));
    report.limits?.push("Up to four spare interruptions during a single initial read with two callers deferred at time zero. Up to 512 probes from one start, three payloads per caller and twelve per answer tag. Each cold copy stops after the first retry. Up to two simulated answers per pair.");
  }
  report.cases = [];
  for (const target of cases) {
    const dir = mkdtempSync(join(tmpdir(), "gamma-recover-"));
    const row = { args: target.args, cut: target.cut, kind: target.kind, state: target.state,
      machine: target.machine, instanceId: target.instanceId };
    if (target.fromReply!==undefined) row.fromReply = target.fromReply;
    if (target.fromCaller!==undefined) row.fromCaller = target.fromCaller;
    if (target.fromFifo!==undefined) row.fromFifo = target.fromFifo;
    report.cases.push(row);
    try {
      const restart = crash(compiler, file, p, dir, target);
      Object.assign(row, { prefix: restart.trace, saved: restart.saved, machineDigest: restart.machineDigest,
        interrupted: restart.claim });
      row.recovery = target.fromFifo===undefined ? await recover(p, dir, restart, gaps) :
        await recoverFifo(p,dir,restart,pairs[target.fromFifo],copyImage);
      if (row.cut === "input-committed" || row.cut === "assigned") {
        const before = row.cut === "assigned" ? "before-assignment" : "before-input-commit";
        const rollback = report.cases.find(c => c.state === row.state && c.kind === row.kind && c.cut === before &&
          c.fromCaller === row.fromCaller);
        requireThat(rollback?.recovery.redelivered === row.machineDigest,
          "Retry after rollback did not reproduce the committed rows for " + row.kind);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  if (p.local) {
    for (const cut of ["before-assignment", "assigned", "before-local-commit", "local-committed"]) {
      if (!report.cases.some(c => c.cut === cut)) gaps.add("No " + cut + " test for " + p.local.operation);
    }
  }
  const receiptGaps = new Map();
  for (const { machine, layout } of p.writer ? [p, p.writer] : [p]) {
    const own = row => !p.writer || row.machine === machine.name;
    const cases = report.cases.filter(own);
    const sent = new Set(cases.map(c => c.interrupted?.kind));
    const inputsTested = new Set(cases.filter(c => c.cut === "input-committed").map(c => c.kind));
    const label = p.writer ? machine.name + " · " : "";
    for (const [kind, op] of Object.entries(layout.operations)) {
      if (op.mode === "local") continue;
      if (op.mode === "emit") gaps.add(label + kind + " is an emit, outside durable delivery");
      else if (!sent.has(kind)) gaps.add(label + "No interrupted send for " + kind);
    }
    for (const event of machine.inputs.events) if (!inputsTested.has(event)) gaps.add(label + "No committed input replay for " + event);
    const observed = new Set();
    for (const row of report.cases) {
      for (const step of row.prefix) if (own(step)) observed.add(step.event);
      for (const end of row.recovery.outcomes) for (const step of end.trace) if (own(step)) {
        observed.add(step.event);
        if (end.receipt && step.send) {
          const event = step.send + "::" + step.reply.tag;
          receiptGaps.set("No accepted sample for " + event,
            "An ordinary trial found no accepted sample for " + event + ". A receipt probe succeeded.");
        }
      }
    }
    for (const event of [...machine.inputs.timers, ...machine.inputs.replies]) {
      if (!observed.has(event)) gaps.add(label + "No recorded transition for " + event);
    }
  }
  report.gaps = [...gaps].map(g=>receiptGaps.get(g) ?? g);
  report.crashes = report.cases.length;
  report.redeliveries = report.cases.reduce((n, c) => n + c.recovery.checks.length, 0);
  // The forced transport copy is outside every program execution.
  // Keep one example per repeated operation, preferring a lost write reply.
  const examples = new Map();
  for (const [i, row] of report.cases.entries()) {
    for (const [j, outcome] of row.recovery.outcomes.entries()) {
      for (const [k, step] of outcome.trace.entries()) {
        if (!step.repeat) continue;
        const operation = methodOf(step.send);
        const witness = { operation, caseIndex: i, outcomeIndex: j, stepIndex: k };
        const previous = examples.get(operation);
        // Prefer a directly interrupted write, then a path requiring
        // fewer invented service answers. A timeout alone may suffice.
        function score(w) {
          const c = report.cases[w.caseIndex];
          const prefix = c.recovery.outcomes[w.outcomeIndex].trace.slice(0, w.stepIndex);
          const indirect = c.cut !== "after-write" || methodOf(c.kind) !== operation;
          return Number(indirect) * (bounds.recoveryDepth + 1) +
            prefix.filter(s => s.event?.includes("::") && !/::(TimedOut|UncertainCrash|Expired)$/.test(s.event)).length;
        }
        if (!previous || score(witness) < score(previous)) examples.set(operation, witness);
      }
    }
  }
  report.programRepeats = [...examples.values()];
  report.dispatchMetadata = dispatchSummary(report.cases);
  report.bodies = checkBodies(report.cases);
  if (report.bodies.firstMismatch) {
    const { boundary, kind, caseIndex } = report.bodies.firstMismatch;
    throw Error("The " + boundary + " disagrees with the issued request at " + kind + " in case " + (caseIndex + 1));
  }
  for (const row of report.cases) checkOriginal(report,row);
  validateSettlements(report);
  report.retiredWrites = retiredWrites(report.cases);
}

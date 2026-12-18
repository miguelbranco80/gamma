// Search for a short observable change under identical, typed inputs.
// No temporal abstraction or language equivalence claim is made here.
import { ArithmeticError, ProtocolError, RefinementError, sameValue } from "../../../runtime/src/index.ts";
import { callerCombinations } from "./caller-values.mjs";
import { candidates, substitutions } from "./compare-probe.mjs";
import { revisions, revisit } from "./compare-revisit.mjs";
import { decision, enforcedProgram, supported } from "./compare-rules.mjs";
import { describe } from "./compare-runtime.mjs";
import { compile, hash, requireThat } from "./load.mjs";
import { hints } from "./sample-values.mjs";
import { actions, advance, starts } from "./decision-model.mjs";

export const defaults = { depth: 6, limit: 100000, elapsedMs: 30 * 86400000, replay: 2, arguments: 12, payloads: 4, probes: 2, revisits: 32 };
export const classes = ["init", "events", "replies", "recovery", "timers", "defer", "sends", "emits", "local", "views", "terminal"];

export async function program(compiler, file, probing = true) {
  const bridge = new URL(probing ? "./compare-probe.mjs" : "./compare-runtime.mjs", import.meta.url).href;
  const { bindings, digest } = await compile(compiler, file, bridge);
  const entries = Object.entries(bindings).filter(([name, v]) => name.endsWith("Machine") && describe(v?.protocol));
  requireThat(entries.length === 1, "Expected a single executable machine or task in " + file);
  const [[name, machine]] = entries;
  const { layout, ignored } = describe(machine.protocol);
  const views = bindings[name.slice(0, -"Machine".length) + "Views"] ?? {};
  const key = bindings.gammaEntry?.model?.key ?? null;
  return {
    machine, views, key, layout, hints: hints(bindings, machine),
    info: { file, machine: machine.name, version: machine.version, digest, ignoredEnforcements: ignored },
  };
}

function surface({ machine, key, views }) {
  return {
    machine: machine.name, key,
    events: [...machine.inputs.events].sort(), replies: [...machine.inputs.replies].sort(),
    local: machine.local && { role: machine.local.role, reply: machine.local.reply }, views: Object.keys(views).sort(),
  };
}

export function delta(a, b, path = "") {
  if (sameValue(a, b)) return;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const child = Array.isArray(a) ? "[" + k + "]" : (path ? "." : "") + k;
      const change = delta(Object.hasOwn(a, k) ? a[k] : undefined, Object.hasOwn(b, k) ? b[k] : undefined, path + child);
      if (change) return change;
    }
  }
  const missing = { absent: true };
  return { path, before: a === undefined ? missing : a, after: b === undefined ? missing : b };
}

function coverage({ machine, layout, views, checks }) {
  const missing = Object.fromEntries(classes.map(c => [c, new Set()]));
  const seen = new Set();
  function hit(c, label) { seen.add(c); missing[c].delete(label); }
  function kindOf(kind) {
    if (machine.inputs.timers.has(kind)) return "timers";
    if (kind === machine.local?.reply) return "local";
    if (/::(Expired|UncertainCrash)$/.test(kind)) return "recovery";
    return kind.includes("::") ? "replies" : "events";
  }
  missing.init.add(machine.name);
  for (const name of Object.keys(views)) missing.views.add(name);
  for (const tag of machine.terminalTags) missing.terminal.add(tag);
  for (const [state, source] of Object.entries(machine.source.states)) {
    for (const name of Object.keys(source.on)) missing[kindOf(name)].add(state + "." + name);
    for (const name of source.defer) missing.defer.add(state + "." + name);
  }
  for (const name of machine.inputs.replies) missing.sends.add(name.split("::")[0]);
  for (const [name, op] of Object.entries(layout.operations)) if (op.mode === "emit") missing.emits.add(name);
  if (machine.local) missing.local.add(machine.local.operation);

  function cover(state, input, step) {
    checks?.accepted(input, step);
    if (!input) hit("init", machine.name);
    else if (step.deferred) hit("defer", state + "." + input.kind);
    else if (Object.hasOwn(machine.source.states[state].on, input.kind)) hit(kindOf(input.kind), state + "." + input.kind);
    for (const cmd of step.outboxCmds) hit("sends", cmd.kind);
    for (const emit of step.emits) hit("emits", emit.kind);
    for (const item of step.transfers ?? []) hit("local", item.operation);
    if (machine.terminalTags.has(step.nextState.tag)) hit("terminal", step.nextState.tag);
  }
  function observed(observation) {
    for (const name of Object.keys(observation.views ?? {})) hit("views", name);
  }
  return { missing, seen, cover, observed };
}

function failure(error) {
  // Errors in the model itself must stop the search as unverified.
  if (!(error instanceof ProtocolError || error instanceof RefinementError || error instanceof ArithmeticError)) throw error;
  return { failed: error.name, message: error.message };
}

function step(program, frame, input, tracker) {
  let viewErrors;
  try {
    // A rejected deferred replay rolls back the whole transaction.
    // Count only steps of a successfully completed decision.
    const staged = tracker ? [] : undefined;
    const result = advance(program, frame, input, staged && ((...args) => staged.push(args)), (name, error) => {
      (viewErrors ??= {})[name] = failure(error);
    });
    if (staged) for (const args of staged) tracker.cover(...args);
    tracker?.observed(result.observation);
    if (viewErrors) result.viewErrors = viewErrors;
    return result;
  } catch (error) {
    const guard = program.checks?.failure(error);
    if (guard) return { guard };
    return { error: failure(error) };
  }
}

function failedRead(a, b) {
  if (!a.observation.views || !b.observation.views) return;
  for (const name of Object.keys({ ...a.viewErrors, ...b.viewErrors })) {
    // Keep success and failure disjoint even if the application itself
    // publishes a record with fields named failed and message.
    const read = r => r.viewErrors?.[name] ?? { value: r.observation.views[name] };
    const before = read(a), after = read(b);
    if (!sameValue(before, after)) return { path: "views." + name, readFailure:true, before, after };
  }
}

function run(pair, frames, input, trackers) {
  const results = pair.map((p, i) => step(p, frames[i], input, trackers?.[i]));
  const [a, b] = results;
  if (a.guard || b.guard) return decision(a, b);
  if (a.error || b.error) {
    const [before, after] = results.map(r => r.error ?? (r.observation.accepted ? "accepted" : "invalid input"));
    if (sameValue(before, after)) throw new Error("Both decisions failed. " + before.message);
    return { change: { path: "decision", before, after } };
  }
  const errors = a.viewErrors ?? b.viewErrors;
  const read = errors && failedRead(a, b);
  // On a failed read compare committed work separately. A successful
  // decision can have both a changed command and a changed public read.
  const change = read
    ? delta({ ...a.observation, views: null }, { ...b.observation, views: null }) ?? read
    : delta(a.observation, b.observation);
  if (change) {
    // Keep the request that was pending just before the differing
    // decision. This field, like the difference, must match on replay.
    // Several attempts can share an operation. Never match by name alone.
    const event=input.event;
    if (event?.attemptId && event.claimGen===1 && pair.every(p=>p.checks)) {
      const [left,right]=frames.map(f=>f.pending.find(c=>c.attemptId===event.attemptId));
      if (left?.kind===event.kind.split("::")[0] && left.payload!==undefined && sameValue(left,right))
        change.replyTo={kind:left.kind,attemptId:left.attemptId,payload:left.payload};
    }
    // For a public caller, every live state must handle, defer or ignore
    // the event. Match the first decision to its generated source table,
    // before any state entry or FIFO replay. Timers and replies can be
    // silently out of scope and do not have this exhaustiveness guarantee.
    if (change.path === "deferred" && pair.every(p => p.machine.inputs.events.has(input.event.kind))) {
      const event = input.event.kind;
      const [before, after] = pair.map(({ machine }, i) => {
        const state = frames[i].state.tag, source = machine.source.states[state];
        const action = results[i].observation.deferred ? "deferred" : Object.hasOwn(source.on, event) ? "handled" : "ignored";
        return { state, action };
      });
      change.caller = { event, before, after };
    }
    // A machine going terminal is less informative than the two answers
    // its callers actually receive. Retain the original difference too.
    if (!change.path.startsWith("views.") && a.observation.views && b.observation.views) {
      const view = read ?? delta(a.observation.views, b.observation.views, "views");
      if (view) change.publicChange = view;
    }
    const [_, area, index] = /^(pending|emits|transfers)\[(\d+)\]/.exec(change.path) ?? [];
    if (area) {
      const item = a.observation[area]?.[index] ?? b.observation[area]?.[index];
      change.operation = item.operation ?? item.kind;
    }
  }
  if (!change && errors) {
    const [[name, error]] = Object.entries(errors);
    throw new Error("Both programs failed to read view " + name + ". " + error.message);
  }
  requireThat(change || a.observation.accepted, "Both programs rejected a generated input");
  return { change, frames: results.map(r => r.frame), done: a.observation.done };
}

function replay(pair, trace) {
  let frames = [];
  for (const input of trace) {
    const next = run(pair, frames, input);
    requireThat(!next.blocked, "Both builds rejected a replayed decision");
    if (next.change) return next.change;
    frames = next.frames;
  }
}

// Try one nearby caller value. Separate two identical arrivals, or
// repeat a positive value after a shared reply when zero differs first.
// Neither the initial counterexample nor the verdict depends on this.
function repeatCaller(pair, plain, found, bounds, explored) {
  const last = found.trace.at(-1), event = last.event;
  if (!event || !pair[0].machine.inputs.events.has(event.kind)) return;
  const separate = found.caller && found.trace.slice(1, -1).some(x => sameValue(x.event, event));
  if (!separate && !(found.trace.length === 2 && found.path === "pending[0]")) return;
  const length = separate ? found.trace.length : 4;
  if (length > 5 || length - 1 > bounds.depth || explored.steps + length > bounds.limit) return;
  const values = event.payload && typeof event.payload === "object" ? Object.values(event.payload) : [event.payload];
  const hints = new Map(values.filter(n => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER && (separate || n === 0))
    .map(n => [n, [n + 1]]));
  const input = substitutions(pair, last, hints).next().value;
  if (!input) return;
  const trace = [];
  let frames = [];
  function take(next) {
    explored.steps++;
    explored.repeatSteps = (explored.repeatSteps ?? 0) + 1;
    if (!trace.length) {
      explored.starts++;
      explored.revisits++;
    }
    explored.revisitSteps++;
    explored.elapsedMs = Math.max(explored.elapsedMs, next.atMs);
    explored.depth = Math.max(explored.depth, trace.length);
    trace.push(next);
    const r = run(pair, frames, next);
    if (r.blocked) explored.bothRejected++;
    frames = r.frames;
    return r;
  }
  function shared(next) {
    const r = take(next);
    return r.frames && !r.change && !r.done;
  }
  for (const step of found.trace.slice(0, -1)) if (!shared(step)) return;
  if (!separate) {
    if (frames[0].pending.length || !shared(input) || frames[0].pending.length !== 1 ||
        frames[0].pending[0].kind !== found.operation) return;
    const reply = actions(pair, frames, bounds, new Set()).take(16).find(x => x.event.attemptId && x.atMs === input.atMs &&
      !/::(Expired|UncertainCrash|TimedOut)$/.test(x.event.kind));
    if (!reply || !shared(reply) || frames[0].pending.length) return;
  }
  const { change } = take(input);
  if (change?.path !== found.path || change.operation !== found.operation ||
      change.before.absent !== found.before.absent || !sameValue(change.caller, found.caller)) return;
  const copy = JSON.parse(JSON.stringify(trace));
  const checked = revisit(plain, bounds, copy, (frames, next) => run(plain, frames, next));
  if (checked.trace?.length === trace.length && sameValue(change, checked.change))
    return { ...change, trace: copy, kind: "decision", replayed: true };
}

function search(pair, bounds, trackers, explored, truncated) {
  const api = delta(...pair.map(surface), "api");
  if (api) return { ...api, trace: [], kind: "interface" };

  function count(input, depth) {
    if (explored.steps === bounds.limit) {
      truncated.add("limit");
      throw new Error("Reached the step budget before finishing the requested samples");
    }
    explored.steps++;
    if (!depth) explored.starts++;
    explored.depth = Math.max(explored.depth, depth);
    explored.elapsedMs = Math.max(explored.elapsedMs, input.atMs);
  }

  const prior = revisions(pair, bounds, truncated);
  const queue = [{ frames: [], trace: [] }];
  const seen = new Set();
  for (let i = 0; i < queue.length; i++) {
    const { frames, trace } = queue[i];
    const seeds = trace.length ? actions(pair, frames, bounds, truncated) : starts(pair, bounds);
    for (const { input, extra, execute } of candidates(pair, seeds, bounds.probes)) {
      count(input, trace.length);
      if (extra) explored.probes++;
      const next = execute(() => run(pair, frames, input, trackers), prior.observe(trace, input));
      if (next.change) {
        return { ...next.change, trace: [...trace, input], kind: "decision" };
      }
      if (next.blocked) { explored.bothRejected++; continue; }
      if (next.done) continue;
      const state = JSON.stringify(next.frames);
      if (seen.has(state)) continue;
      seen.add(state);
      if (trace.length >= bounds.depth) { truncated.add("depth"); continue; }
      queue.push({ frames: next.frames, trace: [...trace, input] });
    }
  }
  requireThat(explored.starts, "No shared inputs could be exercised");

  // Finish the ordinary breadth-first search first. Revisions use the
  // remaining budget and cannot displace the original samples.
  for (const { trace, editedInput } of prior.traces) {
    const result = revisit(pair, bounds, trace, (frames, input, depth) => {
      count(input, depth);
      if (!depth) explored.revisits++;
      explored.revisitSteps++;
      return run(pair, frames, input, trackers);
    });
    if (result.unavailable) explored.unavailable++;
    if (result.blocked) explored.bothRejected++;
    if (result.change) {
      return { ...result.change, trace: result.trace, kind: "decision", revisit: { editedInput, observedAt: trace.length - 1 } };
    }
  }
  const extra = callerCombinations(pair, bounds, bounds.limit - explored.steps, ({ frames, trace }, input) => {
    count(input, trace.length);
    const next = run(pair, frames, input, trackers);
    if (next.blocked) explored.bothRejected++;
    return next;
  });
  if (extra) {
    explored.combinations = extra.summary;
    for (const gap of extra.summary.gaps) truncated.add("combinations." + gap);
    if (extra.change) return { ...extra.change, trace: extra.trace, kind: "decision" };
    if (extra.summary.gaps.includes("limit")) throw new Error("Reached the step budget during caller combinations");
  }
}

function gaps(tracker) {
  return Object.fromEntries(classes.filter(c => tracker.missing[c].size).map(c => [c, [...tracker.missing[c]]]));
}

export async function compare(compiler, files, bounds = defaults, required = [], options = {}) {
  requireThat(options && typeof options === "object" && Object.keys(options).every(k => k === "enforced") &&
    (options.enforced === undefined || typeof options.enforced === "boolean"), "Invalid comparison options");
  const { enforced = false } = options;
  bounds = { ...defaults, ...bounds };
  requireThat(Number.isInteger(bounds.revisits) && bounds.revisits >= 0 && bounds.revisits <= 128, "Expected 0 to 128 revisits");
  const pairOf = prior => Promise.all(files.map((file, i) => enforced
    ? enforcedProgram(compiler, file, prior?.[i]) : program(compiler, file, !prior)));
  const pair = await pairOf();
  const trackers = pair.map(coverage);
  const explored = { starts: 0, steps: 0, depth: 0, elapsedMs: 0, probes: 0, revisits: 0, revisitSteps: 0, unavailable: 0 };
  if (enforced) explored.bothRejected = 0;
  const truncated = new Set();
  let change, repeat, error;
  try {
    if (enforced) supported(pair);
    const found = search(pair, bounds, trackers, explored, truncated);
    if (found?.kind === "decision") {
      const plain = await pairOf(pair);
      requireThat(pair.every((p, i) => p.info.digest === plain[i].info.digest), "Program changed during replay");
      const { trace, kind, revisit: revision, ...expected } = found;
      const inputs = JSON.parse(JSON.stringify(trace));
      const repeated = revision
        ? revisit(plain, bounds, inputs, (frames, input) => run(plain, frames, input))
        : { change: replay(plain, inputs), trace: inputs };
      requireThat(repeated.trace?.length === trace.length && sameValue(expected, repeated.change),
        "A changed decision failed to replay");
      found.replayed = true;
      if (enforced && bounds.probes && explored.revisits < bounds.revisits) {
        try { repeat = repeatCaller(pair, plain, found, bounds, explored); }
        catch { explored.repeatUnavailable = true; }
      }
    }
    change = found;
  } catch (e) { error = e.message; }
  const sampled = classes.filter(c => trackers.every(t => t.seen.has(c)));
  const [before, after] = trackers.map(gaps);
  if (enforced) {
    for (const [i, gaps] of [before, after].entries()) {
      const unvisited = pair[i].checks.rows.filter(rule => !rule.accepted).map(rule => rule.name);
      if (unvisited.length) gaps.enforcements = unvisited;
    }
    if (!change && !error && (before.enforcements || after.enforcements)) {
      error = "No accepted exchange for one or more runtime rules. See uncovered enforcements.";
    }
  }
  const missing = required.filter(c => c === "all"
    ? Object.keys(before).length || Object.keys(after).length || truncated.size
    : !sampled.includes(c) || before[c] || after[c]);
  if (!change && !error && !["views", "sends", "emits", "terminal", "local", "timers", "defer"].some(c => sampled.includes(c))) {
    error = "No observable work, view or terminal reached";
  }
  if (!change && !error && missing.length) error = "Required coverage missing for " + missing.join(", ");
  return {
    schema: 1, status: change ? "changed" : error ? "unverified" : "sampled",
    before: pair[0].info, after: pair[1].info,
    ...(enforced && { enforcement: "included", guardCoverage: { before: pair[0].checks.rows, after: pair[1].checks.rows } }),
    scope: enforced
      ? "Fresh generated decisions with runtime guards. Synthetic replies, including local caller answers. No worker queue, verifier, storage or upgrades."
      : "Fresh decisions with synthetic inputs. Owner rules omitted. No hosts, storage, upgrades or recovery worker.",
    limits: ["Sampled values, event orders and clock boundaries. No branch completeness or equivalence.",
      "Revisited traces change one earlier scalar. Inverting observed arithmetic or concatenation can suggest a value. A sample never proves equality.",
      "Extra combinations use flat scalar caller records from a selected start at time zero up to the first external call.",
      "Recovery means typed crash and expiry replies. Local transfers have synthetic peers."],
    bounds, explored, proven: [], sampled,
    uncovered: { before, after, bounds: [...truncated], required: missing },
    ...(change && { change }), ...(repeat && { repeat }), ...(error && { error }),
    ...(enforced && change?.replayed && {
      replayDigest: hash(JSON.stringify([pair[0].info.digest, pair[1].info.digest, change])),
      ...(repeat && { repeatDigest: hash(JSON.stringify([change, repeat])) }),
    }),
  };
}

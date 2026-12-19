// Derive scalar invariants from checked decisions. A request counter is
// mathematical bookkeeping, absent from both the runtime and the program.
// Every successful step increases it by the number of new queues, even if
// an entry simultaneously retires an old attempt of the same operation.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkDecisions, CoverageError } from "./decision-coverage.mjs";
import { checkSourceGuards } from "./guard-source.mjs";
import { checkLocalReplies, checkSourceAssignments } from "./assignment-source.mjs";
import { checkSourceViews } from "./view-source.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { and, or, numeric, holds, compact, invariant, tagSlot } from "./induction-logic.mjs";
import { outgoing } from "./outgoing-facts.mjs";
import { requestLimits } from "./request-limits.mjs";
import { replyTotals } from "./reply-totals.mjs";
import { replyBalances } from "./reply-balances.mjs";
import { evaluations } from "./evaluations.mjs";
import { ranking } from "./ranking.mjs";
import { thresholds as numericThresholds } from "./numeric-thresholds.mjs";
import { prerequisites, obligations } from "./prerequisites.mjs";

const caps = { paths: 1024, states: 96, methods: 12, facts: 8000, rounds: 128, checks: 40000, bytes: 16 << 20 };
const count = name => "queued(" + name + ")";
const handled = name => "handled(" + name + ")";
const answer = event => event?.includes("::") ? event.split("::")[0] : null;
const saved = name => name === "saved" || name.startsWith("saved.");

function invoke(command, args, input) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 12000, maxBuffer: caps.bytes, input });
  if (r.error) throw r.error;
  requireThat(r.status === 0 && !r.stderr.trim(), r.stderr.trim() || command + " did not complete");
  return r.stdout.trim();
}

export function inductionPlan(compiler, file, digest, options = {}) {
  const {exchange,views,receipts,events}=options;
  requireThat([exchange,views,receipts,events].filter(Boolean).length<=1,"Choose one source projection");
  const cmd = events ? "__event-plan" : receipts ? "__receipt-plan" : views ? "__observation-plan" :
    exchange ? "__exchange-plan" : "__induction-plan";
  const input = JSON.parse(invoke(compiler,[cmd,file]));
  const plan = exchange ? { ...input.plan, exchangeTerms: input.terms } : input;
  return checkedInductionPlan(plan,digest,options);
}

// A public verification can pass the checked snapshot directly. Rebuilding
// the root file after TLC could otherwise mix two different programs.
export function checkedInductionPlan(plan,digest,{ receipts=false,events=false,views=false,
    keepGuardSource=false,keepAssignmentSource=false,guardOut,viewOut=guardOut,replyOut=guardOut }={}) {
  prepareSource(plan,digest,receipts);
  return checkSource(plan,{receipts,events,views,keepGuardSource,keepAssignmentSource,guardOut,viewOut,replyOut});
}

// Structural inventory is available even if a solver needed for a
// correspondence check is missing. Only the second stage enables proofs.
export function prepareSource(plan,digest,receipts=false) {
  plan.digest = hash(plan.source);
  checkDecisions(plan,receipts);
  requireThat(digest === undefined || plan.digest === digest, "Program changed during inductive analysis");
  return plan;
}

export function checkSource(plan,{events,views,keepGuardSource,keepAssignmentSource,guardOut,viewOut,replyOut=guardOut}) {
  plan.guards = checkSourceGuards(plan,guardOut);
  plan.assignments = checkSourceAssignments(plan,guardOut);
  if (events) plan.localReplyValues = checkLocalReplies(plan,replyOut);
  if (views && plan.replySchema.views.length) {
    plan.viewProjection = checkSourceViews(plan,viewOut);
    for (const v of plan.viewReads.views) for (const arm of v.arms) delete arm.source;
  }
  if (!keepAssignmentSource) delete plan.assignmentSource;
  if (!keepGuardSource) {
    delete plan.guardSource;
    delete plan.guardFunctions;
  }
  delete plan.source;
  return plan;
}

function solver(counters) {
  return function check(prefix, questions, { candidates = false } = {}) {
    requireThat((counters.checks += questions.length) <= caps.checks, "Too many inductive checks");
    const body = prefix + questions.map(x => "(push 1)\n(assert " + x + ")\n(check-sat)\n(pop 1)\n").join("");
    requireThat(body.length < caps.bytes, "Inductive query too large");
    const answers = invoke("z3", ["-in", "-smt2", "-T:8"], body).split(/\r?\n/);
    // Candidate pruning only. Discard an unresolved guess, including
    // unasked questions after a timeout. Certification still requires
    // exact answers for the final conjunction over every incoming step.
    const partial = candidates && answers.at(-1) === "timeout" && answers.length <= questions.length;
    if (partial) answers.pop();
    const decided = x => x === "sat" || x === "unsat";
    requireThat((partial || answers.length === questions.length) && answers.some(decided) &&
      answers.every(x => decided(x) || (candidates && x === "unknown")),
      "Inductive solver returned an incomplete answer");
    return questions.map((_,i) => decided(answers[i]) ? answers[i] === "sat" : null);
  };
}

function thresholds(plan) {
  const ns = plan.constants.filter(n => Number.isSafeInteger(n) && n >= 0 && n <= 256).slice(0, 16);
  // Include straight-line batches even if the program never mentions
  // their size. Only the candidate vocabulary is bounded, never a count.
  const batches = new Map();
  for (const h of plan.handlers) for (const r of h.routes) {
    for (const [op, sends] of Map.groupBy(r.sends, s => s.operation)) {
      if (!batches.has(op)) batches.set(op, new Map());
      const totals = batches.get(op);
      totals.set(h.from, Math.max(totals.get(h.from) ?? 0, sends.length));
    }
  }
  const totals = [...batches.values()].map(m => [...m.values()].reduce((a,b) => a + b, 0));
  const sizes = Array.from({ length: 1 + Math.min(12, Math.max(2, ...totals)) }, (_, i) => i);
  return [...new Set([...sizes, ...ns.flatMap(n => [Math.max(0, n - 1), n, n + 1])])].sort((a,b) => a - b);
}

// Generate candidates without deciding which fields represent counters,
// limits, payment identities or people. Type bounds alone are omitted.
function candidates(context, shape, operations, numbers, include = saved) {
  const out = [];
  const all = Object.entries({ ...context, ...shape });
  for (const { operation, trigger } of operations) {
    const a = count(operation);
    if (trigger) out.push({ a, op: "<=", b: handled(trigger) });
    for (const n of numbers) out.push({ a, op: "<=", b: n });
    for (const [field, type] of Object.entries(shape)) {
      if (numeric(type)) for (const shift of [0, -1, 1]) out.push({ a, op: "==", b: field, shift });
    }
  }
  for (const [i, [a, type]] of all.entries()) {
    if (!include(a)) continue;
    if (numeric(type)) {
      for (const n of numbers) {
        if (n > 0 || type !== "Nat") out.push({ a, op: ">=", b: n });
        out.push({ a, op: "<=", b: n });
      }
    }
    if (type === "Bool") for (const b of [true, false]) out.push({ a, op: "==", b });
    for (const [b, other] of all.slice(0, i)) {
      if (type !== other && !(numeric(type) && numeric(other))) continue;
      for (const op of ["==", "!="]) out.push({ a, op, b });
    }
  }
  return out;
}

// Extra probes never displace the original state candidates. Compare
// two numeric fields even when neither one has any useful literal bound.
function* stronger(shape, operations, extra, context) {
  const fields = Object.entries({ ...context, ...shape }).filter(([,type]) => numeric(type));
  for (const [i,[a]] of fields.entries()) if (context && saved(a)) {
    for (const [b] of fields.slice(0,i)) for (const op of ["<",">","<=",">="]) yield { a,op,b };
  }
  for (const b of extra) {
    for (const [a,type] of fields) if (saved(a)) {
      if (type !== "Nat" || b > 0) yield { a, op:">=", b };
      if (type !== "Nat" || b >= 0) yield { a, op:"<=", b };
    }
    if (b >= 0) for (const { operation } of operations) yield { a:count(operation), op:"<=", b };
  }
}

function prepare(plan) {
  let header = plan.smt;
  const steps = plan.handlers.flatMap(h => h.routes.map(r => ({ h, r })));
  const methods = steps.flatMap(({ r }) => r.sends.map(s => [s.operation, s.kind]));
  const operations = [...new Map(methods)].map(([operation, kind]) => ({ operation, kind }));
  requireThat(plan.states.length <= caps.states && steps.length <= caps.paths &&
    operations.length <= caps.methods, "Inductive analysis budget exceeded");
  for (const op of operations) {
    const causes = new Set(steps.filter(s => s.r.sends.some(x => x.operation === op.operation)).map(s => answer(s.h.event)));
    const [trigger] = causes;
    // Infer a relation with the number of handled answers. Do not assume
    // the caller obeys the protocol while proving that relation.
    if (causes.size === 1 && trigger && trigger !== op.operation &&
        operations.some(o => o.operation === trigger && o.kind !== "local")) op.trigger = trigger;
  }
  for (const [i, op] of operations.entries()) {
    header += "(declare-const n" + i + " Int)\n";
    op.used = operations.some(o => o.trigger === op.operation);
    if (op.used) header += "(declare-const h" + i + " Int)\n";
  }
  const numbers = thresholds(plan);
  const states = new Map(), named = [];
  let guesses = 0;
  for (const { tag, shape, slots } of plan.states) {
    const facts = candidates(plan.context, shape, operations, numbers);
    // Only an outer tag can be read unconditionally. A nested tag or
    // payload is meaningful only on paths selecting its constructor.
    for (const a of Object.keys(slots ?? {})) {
      if (tagSlot(a) && a.indexOf("#") === a.lastIndexOf("#")) {
        if (a.includes(".#is_")) named.push({ tag, a });
        else for (const b of [true,false]) facts.push({ a, op:"==", b });
      }
      // The witness plan also asks if a particular terminal result can
      // be ruled out. Missing projections discard this fact as usual.
      if (a.startsWith("saved.#returns.")) facts.push({ a, op:"==", b:false });
    }
    guesses += facts.length;
    requireThat(guesses <= caps.facts, "Too many candidate facts");
    states.set(tag, { tag, excluded: true, facts });
  }
  requireThat(states.size === plan.states.length && !states.has(null), "Ambiguous state schema");
  const hints = numericThresholds(plan,numbers,script => invoke("z3",["-in","-smt2","-T:2"],script));
  const incoming = Map.groupBy(steps,s => s.r.to);
  for (const { tag, shape } of plan.states) {
    if (!operations.length && !Object.values(shape).some(numeric)) continue;
    const routes = (incoming.get(tag) ?? []).map(s => s.r);
    const extra = hints.extra(routes,{ propagate:true, counts:operations.length > 0 });
    for (const fact of stronger(shape,operations,extra,plan.context)) {
      if (guesses >= caps.facts) { hints.stats.truncated++; break; }
      states.get(tag).facts.push(fact);
      guesses++;
    }
  }
  // A large sum repeated across many states must not displace the
  // original vocabulary or prevent certification of the whole model.
  let skippedTags = 0;
  for (const { tag, a } of named) {
    if (!incoming.has(tag)) continue;
    if (guesses + 2 > caps.facts) { skippedTags++; continue; }
    for (const b of [true,false]) states.get(tag).facts.push({ a, op:"==", b });
    guesses += 2;
  }
  for (const [j, step] of steps.entries()) {
    const { h, r } = step;
    requireThat(states.has(r.to) && (h.from === null || states.has(h.from)), "Unknown state");
    const pre = { ...h.vars }, post = { ...r.updates };
    for (const k of Object.keys(plan.context)) post[k] = h.vars[k];
    const assumptions = [h.domain, r.when];
    // Only caller payloads can supply this condition. The full validator
    // also uses context and saved fields. Derive saved bounds from writes.
    if (h.inputNumbers) assumptions.push(h.inputNumbers);
    for (const [i, { operation, used }] of operations.entries()) {
      if (used) {
        const key = handled(operation), old = h.from === null ? "0" : "h" + i;
        pre[key] = old;
        post[key] = answer(h.event) === operation ? "(+ " + old + " 1)" : old;
        if (h.from !== null) assumptions.push("(>= " + old + " 0)");
      }
      const key = count(operation), start = h.from === null ? "0" : "n" + i;
      pre[key] = start;
      if (h.from !== null) assumptions.push("(>= " + start + " 0)");
      const increments = r.sends.filter(s => s.operation === operation)
        .map(s => "(ite " + s.when + " 1 0)");
      post[key] = increments.length ? "(+ " + start + " " + increments.join(" ") + ")" : start;
    }
    Object.assign(step, { pre, post, guard: and(assumptions), id: "s" + j });
  }
  const admissions = plan.handlers.filter(h => h.inputNumbers);
  requireThat(admissions.every(h => h.from !== null && plan.callers.includes(h.event) &&
    !plan.timers.some(t => t.event === h.event) && h.valid), "Expected a validated caller payload");
  return { header, states, steps, operations, numbers, guesses, hints, skippedTags, admissions,
    terminals: new Set(plan.states.filter(s => s.terminal).map(s => s.tag)) };
}

// Initially even "this state cannot occur" is a conjecture. Seed the
// analysis only from initial decisions. Recheck every outgoing path when
// a source state loses any hypothesis, including paths back to itself.
function infer(model, check, stats, work = new Set([null])) {
  const { states, steps } = model;
  while (work.size) {
    requireThat(++stats.rounds <= caps.rounds, "Induction did not converge within the round limit");
    const active = steps.filter(s => work.has(s.h.from));
    if (!active.length) break;
    // Shorten only the premise. A weaker bound still needs its own
    // check, since it may survive after a stronger one is refuted.
    const premises = new Map();
    for (const tag of work) {
      const state = states.get(tag);
      if (state) premises.set(tag, { ...state, facts: compact(state.facts) });
    }
    work = new Set();
    const groups = Map.groupBy(active, s => s.r.to);
    let prefix = model.header;
    for (const { h, pre, guard, id } of active) {
      // Share each premise across the batch. A zero-argument define-fun
      // expands the entire conjunction again in every candidate check.
      const enabled = and([guard, invariant(premises.get(h.from), pre)]);
      prefix += "(declare-const " + id + " Bool)\n(assert (= " + id + " " + enabled + "))\n";
    }
    const questions = [], discard = [];
    for (const [to, incoming] of groups) {
      const state = states.get(to);
      if (state.excluded) {
        questions.push(or(incoming.map(s => s.id)));
        discard.push(() => { state.excluded = false; work.add(to); });
      }
      for (const f of state.facts) {
        questions.push(or(incoming.map(s => and([s.id, "(not " + holds(s.post, f) + ")"]))));
        discard.push(() => { state.facts = state.facts.filter(g => g !== f); work.add(to); });
      }
    }
    if (questions.length) check(prefix, questions, { candidates:true }).forEach((sat,i) => {
      if (sat === null) stats.unresolved = (stats.unresolved ?? 0) + 1;
      if (sat !== false) discard[i]();
    });
  }
  for (const s of states.values()) s.facts = s.excluded ? [] : compact(s.facts);
}

// Forget all intermediate solver results. Recheck just the final
// conjunction reported to the reader, on every incoming transition.
function certificate(model) {
  const { header, states, steps, operations } = model;
  const starts = steps.filter(s => s.h.from === null).map(s => s.guard);
  const refutations = steps.map(({ h, r, pre, post, guard }) => {
    const facts = [invariant(states.get(r.to), post), ...obligations(model.rules, h, r, pre)];
    const name = h.from === null ? "init" : h.from + " on " + h.event;
    const fields = Object.entries(h.vars).map(([k, v]) => v + "=" + k).join(" ");
    const results = Object.entries(post).filter(([k]) => k.startsWith("saved.#returns."))
      .map(([k,v]) => "\n; result " + r.to + "." + k.slice("saved.#returns.".length) + " = " + v).join("");
    return "; " + name + " -> " + r.to + " at L" + r.line + "\n; " + fields + results +
      "\n(and " + guard + "\n     " + invariant(states.get(h.from), pre) +
      "\n     (not " + and(facts) + "))";
  });
  // A live reply exclusion is conditional on both its issuing decision
  // and every stay preserving the impossibility of taking the exit.
  for (const {label,term} of model.replyChecks ?? [])
    refutations.push("; "+label+"\n"+term);
  // No old state fact or chosen exit may justify a restriction on the
  // incoming event. Check each one against the full validator alone.
  for (const h of model.admissions ?? [])
    refutations.push("; Can a valid " + h.event + " violate its numeric premise at L" + h.line + "?\n" +
      and([h.domain, h.valid, "(not " + h.inputNumbers + ")"]));
  const counters = operations.map(({ operation, used }, i) => "; n" + i + " = " + count(operation) +
    (used ? ", h" + i + " = " + handled(operation) : "")).join("\n");
  return header + counters + "\n; Is there an abstract initial decision? Expect sat.\n" +
    "(push 1)\n(assert " + or(starts) + ")\n(check-sat)\n(pop 1)\n" +
    "; Can init or any step break the final conjunction? Expect unsat.\n" +
    "(assert (or\n" + refutations.join("\n") + "\n))\n(check-sat)\n";
}

function certify(model, version, out, name) {
  const script = certificate(model);
  requireThat(script.length < caps.bytes, "Inductive certificate too large");
  const reply = invoke("z3", ["-in", "-smt2", "-T:8"], script);
  requireThat(reply.replaceAll("\r", "") === "sat\nunsat", "Failed to certify the final inductive facts");
  const proof = { digest: hash(script), solver: version, expected: ["sat","unsat"] };
  if (out) {
    proof.file = name;
    writeFileSync(join(out, name), script, { flag: "wx" });
  }
  return proof;
}

// A second induction may mark an arbitrary occurrence, supply different
// candidate facts and use its own entry points. Recheck the final
// conjunction with exactly the same independent pass as state induction.
export function inductRelations(model, out, file) {
  const version = invoke("z3", ["--version"]);
  const stats = proposeRelations(model);
  return { stats, proof: certify(model, version, out, file) };
}

// Rebuild the very same certificate before using a state fact in a new
// query. Keep the original counter declarations and pre-state variables.
// In particular, a missing count must never turn into a false premise.
export function certifiedInputs(plan,facts) {
  if (facts?.status!=="proved" || facts.digest!==plan.digest || !Array.isArray(facts.states) ||
      !same(facts.proof?.expected,["sat","unsat"])) return;
  const model=prepare(plan);
  if (!same([...model.states.keys()],facts.states.map(s=>s.tag))) return;
  model.states=new Map(facts.states.map(s=>[s.tag,s]));
  model.rules=facts.prerequisites??[];
  if (hash(certificate(model))!==facts.proof.digest) return;
  const before=new Map(model.steps.map(({h,pre})=>[h,invariant(model.states.get(h.from),pre)]));
  return {header:model.header,before,digest:facts.proof.digest};
}

// Search supplies hypotheses only. Consumers must prove the final
// conjunction against their own entry and step relation.
export function proposeRelations(model) {
  const guesses = [...model.states.values()].reduce((n,s) => n + s.facts.length, 0);
  requireThat(model.steps.length <= caps.paths && guesses <= caps.facts, "Relation inference budget exceeded");
  const stats = { paths: model.steps.length, guesses, rounds: 0, checks: 0 };
  infer(model, solver(stats), stats);
  return stats;
}

// A relation may be certified together with its enclosing rule. Archive
// the same final conjunction the independent induction pass checked.
export { candidates as relationCandidates, certificate as relationCertificate, thresholds as countThresholds };

export function induct(plan, out, { statesOnly = false, evaluationsOnly = false, replyChecks } = {}) {
  const model = prepare(plan);
  if (statesOnly) model.replyChecks = replyChecks;
  const { states, operations, guesses, steps } = model;
  const stats = { paths: steps.length, guesses, rounds: 0, checks: model.hints.stats.objectives, thresholds: model.hints.stats };
  const check = solver(stats);
  const version = invoke("z3", ["--version"]);
  infer(model, check, stats);
  // Strengthening a reachable state requires checking *all* its incoming
  // paths from scratch, including stays and loops, even after convergence.
  const first = stats.thresholds.objectives;
  const extra = model.hints.refine(model,caps.checks - stats.checks);
  stats.checks += stats.thresholds.objectives - first;
  if (extra.length) {
    for (const { tag, shape } of plan.states) {
      const s = states.get(tag);
      if (s.excluded) continue;
      for (const f of stronger(shape,[],extra)) {
        if (s.facts.some(g => f.a === g.a && f.op === g.op && Number.isSafeInteger(g.b) &&
            (f.op === "<=" ? f.b >= g.b : f.b <= g.b))) continue;
        if (stats.guesses >= caps.facts) { stats.thresholds.truncated++; break; }
        stats.guesses++;
        s.facts.push(f);
      }
    }
    if (stats.guesses > guesses) infer(model,check,stats,new Set([null,...states.keys()]));
  }
  model.rules = statesOnly || evaluationsOnly ? [] : prerequisites(model, check, stats);
  const gaps = [...plan.gaps];
  if (model.skippedTags) gaps.push("Skipped " + model.skippedTags + " constructor tests at the state fact limit");
  if (stats.unresolved) gaps.push("Some state conjectures were unresolved and discarded.");
  const { skipped, unknown, truncated } = model.hints.stats;
  if (skipped || unknown || truncated) gaps.push("Some numeric threshold suggestions were omitted. Bounds may be loose.");
  if (stats.prerequisites?.skipped) gaps.push("Skipped " + stats.prerequisites.skipped + " groups of prerequisites at the search limit");
  if (stats.prerequisites?.skippedTriples) gaps.push("Skipped " + stats.prerequisites.skippedTriples + " three-flag assignments at the search limit");
  if (stats.prerequisites?.skippedImplications) gaps.push("Skipped " + stats.prerequisites.skippedImplications + " Boolean implications at the search limit");
  const proof = certify(model, version, out, statesOnly ? "witness-states.smt2" : "induction.smt2");
  const all = [...states.values()];
  if (statesOnly) return { digest: plan.digest, proof, states: all, gaps };
  const checks = { checks: 0 };
  const solve = script => invoke("z3", ["-in","-smt2","-T:8"], script);
  const evaluation = evaluations(plan, model, solver(checks), solve, out, proof.digest);
  stats.evaluationChecks = checks.checks;
  if (evaluationsOnly) return { status: "proved", digest: plan.digest, proof, evaluation, gaps, states:all,
    guards:plan.guards, assignments:plan.assignments };
  const requests = operations.map(({ operation, kind }) => {
    const maxima = all.filter(s => !s.excluded).map(s => s.facts.find(f => f.a === count(operation) && f.op === "<=" && Number.isSafeInteger(f.b))?.b);
    const counters = all.flatMap(s => s.facts.filter(f => f.a === count(operation) && f.op === "==")
      .map(f => ({ state: s.tag, field: f.b, shift: f.shift })));
    return { operation, kind, upperBound: maxima.length && maxima.every(Number.isSafeInteger) ? Math.max(...maxima) : null, counters };
  });
  // The inference covers even spurious answers. A bound using one
  // handled answer per request has a different premise. Keep it separate.
  for (const { operation, trigger } of operations) {
    if (!trigger || !all.every(s => s.excluded || s.facts.some(f =>
      f.a === count(operation) && f.op === "<=" && f.b === handled(trigger)))) continue;
    const n = requests.find(r => r.operation === trigger).upperBound;
    const item = requests.find(r => r.operation === operation);
    if (n !== null && (item.upperBound === null || n < item.upperBound)) item.withSingleReply = { trigger, upperBound: n };
  }
  const snapshotEvaluation = plan.snapshots ?
    evaluations(plan.snapshots, null, solver({ checks:0 }), solve, out) : undefined;
  const progress = { checks: 0 };
  const ranked = ranking(plan, model, solver(progress), solve, out, proof.digest);
  ranked.checks = progress.checks;
  return { status: "proved", digest: plan.digest, proof, stats, requests, states: all, prerequisites: model.rules, evaluation, snapshotEvaluation, ranking: ranked, gaps,
    outgoing: outgoing(model, solver({ checks: 0 }), solve, out, proof.digest, plan.constants),
    requestLimits: requestLimits(plan,solver({ checks:0 }),solve,out,inductRelations),
    replyTotals: replyTotals(plan,model,solver({checks:0}),solve,out,proof),
    replyBalances: replyBalances(plan,model,solver({checks:0}),solve,out,proof),
    scope: "All successful decisions from fresh starts on validated values and safe clocks, including replay. Counts refer to new requests queued by the program.",
    limits: [
      "The compiler, scalar translation and Z3 are trusted. No migration, host delivery or recipient commit is proved.",
      "The initial domain can include invalid values and failed decisions. Existence of an actual start or path is not proved.",
      ...model.admissions.length ? ["Numeric conditions on caller data rely on the generated event validator at delivery and deferred replay."] : [],
      "Prerequisites are necessary only in the indicated handler. They can be incomplete and never establish sufficiency.",
      "Numeric bounds are necessary. They can be loose. Reaching an endpoint requires separate evidence.",
      "A missing bound is inconclusive. A finite upper bound need not be tight. The withSingleReply bound assumes at most one handled reply per queued request on its trigger. Repetition results list their own assumptions.",
    ] };
}

// Optional for interactive inspection. Absence of a solver cannot
// confer a proof. CI requires and tests these certificates separately.
export function sourceFacts(compiler, file, out) {
  let plan;
  try {
    plan = inductionPlan(compiler, file, undefined, {guardOut:out});
    const result={...induct(plan, out),guards:plan.guards,assignments:plan.assignments};
    if (plan.handlers.some(h=>h.routes.some(r=>r.localReplies.length))) {
      try {
        const events=inductionPlan(compiler,file,plan.digest,{events:true,replyOut:out});
        const sites=p=>p.handlers.flatMap(h=>h.routes.map(r=>
          [h.from,h.event,h.line,r.to,r.line,r.localReplies.length]));
        if (!same(sites(plan),sites(events)))
          throw new CoverageError("Event projection has different local reply sites");
        result.localReplyValues=events.localReplyValues;
      } catch (error) {
        if (error instanceof CoverageError) throw error;
        result.localReplyValues={status:"unverified",error:error.message.slice(0,300)};
      }
    }
    if (plan.replySchema.views.length) {
      try {
        const alternate={};
        const reads=inductionPlan(compiler,file,plan.digest,{
          views:true,viewOut:out ?? false,guardOut:{dir:out,base:plan,alternate}
        });
        result.viewProjection=reads.viewProjection;
        if (Object.keys(alternate).length) result.viewProjection.alternate=alternate;
      } catch (error) {
        if (error instanceof CoverageError) throw error;
        result.viewProjection={status:"unverified",error:error.message.slice(0,300)};
      }
    }
    return result;
  } catch (error) {
    if (error instanceof CoverageError) throw error;
    // Keep the build identity for independent analyses. Only a certified
    // result supplies invariants, request bounds or other induction facts.
    return { status: "unverified", digest: plan?.digest, error: error.message.slice(0, 300) };
  }
}

// Replay old targets, never old assumptions. Keep both certificates
// distinct from what the current source alone suggested checking.
export function recheckRequestLimits(compiler, file, digest, changes, out) {
  const retry = changes.filter(c => c.kind === "request-limit");
  if (!retry.length) return;
  try {
    const plan = inductionPlan(compiler,file,digest);
    const solve = script => invoke("z3",["-in","-smt2","-T:8"],script);
    return { digest, requested:retry.length,
      ...requestLimits(plan,solver({ checks:0 }),solve,out,inductRelations,retry) };
  } catch (error) {
    return { status:"unverified", rows:[], error:error.message.slice(0,300) };
  }
}

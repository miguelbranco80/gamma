// Lower bounds on live work after successful decisions. A row can
// represent many concrete stores. A missing name means "possibly absent".
// For each reply class remember at most one command. An arbitrary
// delivery of that class can remove the entire credit.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sourceSteps, not } from "../core/graph.mjs";
import { inductiveStep } from "../core/preservation.mjs";
import { z3, answers } from "../core/solver.mjs";
import { cycleLines } from "./caller-cycles.mjs";
import { timerExitLines } from "./timer-exits.mjs";
import { callerWaitText } from "./caller-exits.mjs";
import { and, or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash, requireThat, same } from "./load.mjs";

const alarm = name => "after " + name;
const violation = (terms,x) => and([...terms,"(not " + x + ")"]);
const value = (flags,vars) => and(Object.keys(flags).map(k => flags[k] ? vars[k] : "(not " + vars[k] + ")"));
const initial = { tag:null, flags:{}, live:[] };

function solve(prefix, terms) {
  if (!terms.length) return [];
  requireThat(terms.length <= 12000, "Too many live-work checks");
  const input = prefix + terms.map(x => "(push 1)\n(assert " + x + ")\n(check-sat)\n(pop 1)\n").join("");
  requireThat(input.length < (16 << 20), "Live-work query too large");
  const results = answers(z3(input,undefined,11000,undefined,1<<20),terms.length);
  requireThat(!results.includes("unknown"),"Live-work queries incomplete");
  return results.map(x => x === "sat");
}

// Count a source of future work only if all the legal ways of settling
// it have handlers in this very tag. An explicit ignore or deferral
// can retire an attempt without committing another handler.
function vocabulary(p, plan, tag) {
  const m = p.machine, state = m.source.states[tag];
  const handles = e => Object.hasOwn(state.on,e) && !state.defer.includes(e) &&
    plan.handlers.some(h => h.from === tag && h.event === e);
  const timer = plan.timers.find(t => t.state === tag && t.event === state.timer &&
    m.inputs.timers.has(t.event) && handles(t.event))?.event;
  const known = new Map();
  if (timer) known.set(alarm(timer),"timer");
  for (const [name,op] of Object.entries(p.layout.operations)) {
    const answers = Object.keys(op.replies ?? {}).map(x => name + "::" + x);
    if (!answers.length || !answers.every(handles)) continue;
    if (op.mode === "local") {
      if (m.local?.role === "task" && m.local.operation === name &&
        answers.length === 1 && m.local.reply === answers[0]) known.set(name,"local");
    } else if (op.mode === "read" || op.mode === "write") {
      const events = [...m.inputs.replies].filter(x => x.startsWith(name + "::"));
      if (same(events.sort(),answers.sort())) known.set(name,"remote");
    }
  }
  return { known,timer, callers:plan.callers.filter(c => m.inputs.events.has(c) && !m.inputs.timers.has(c) && handles(c)) };
}

function model(p, plan, premises=new Map()) {
  requireThat(p.info.digest === plan.digest,"Source changed before checking live work");
  const states = new Map(), routes = [];
  let header = plan.smt, n = 0;
  for (const s of plan.states) {
    requireThat(!!s.terminal === p.machine.terminalTags.has(s.tag),"Terminal tags disagree");
    if (s.terminal) continue;
    // Ordinary saved values remain symbolic. Split on a few total
    // constructor flags to follow guarded sends through stays.
    const keys = Object.keys(s.slots).filter(k => /^[^#]+\.#is(Some|Ok)$/.test(k)).slice(0,3);
    const options = Array.from({ length:1<<keys.length }, (_,i) =>
      Object.fromEntries(keys.map((k,j) => [k,!!(i & (1<<j))])));
    states.set(s.tag,{ ...vocabulary(p,plan,s.tag), keys, options });
  }
  for (const {h,r,post,guard:route} of sourceSteps(plan)) {
    if (p.machine.terminalTags.has(r.to)) continue;
    const target = states.get(r.to);
    for (const k of target.keys) if (!post[k]) {
      post[k] = "work_bit_" + n++;
      header += "(declare-const " + post[k] + " Bool)\n";
    }
    const supply = new Map();
    if (r.entered && target.timer) supply.set(alarm(target.timer),"true");
    for (const [op,sends] of Map.groupBy(r.sends,s => s.operation)) {
      if (target.known.has(op)) supply.set(op,or(sends.map(s => s.when)));
    }
    const guard = premises.has(h) ? and([route,...premises.get(h)]) : route;
    routes.push({ h,r,guard,post,supply });
  }
  return { states,routes,header };
}

function preserve({ h,r },row) {
  if (r.entered || h.from !== r.to || h.ambient?.cancel !== null) return [];
  return row.live.filter(name => alarm(h.event) !== name && !h.event.startsWith(name + "::"));
}

// Construct candidate rows by propagating the minimum work we know
// survives each source path. Extra paths only weaken this guess.
function discover({ states,routes,header }) {
  const probes = [], parts = [];
  for (const step of routes) {
    const { h,r,guard,post,supply } = step;
    for (const before of states.get(h.from)?.options ?? [initial.flags]) {
      for (const flags of states.get(r.to).options) {
        const tests = [guard,value(before,h.vars),value(flags,post)];
        const index = probes.push(and(tests)) - 1;
        const offers = [...supply].map(([name,test]) => [name,probes.push(violation(tests,test)) - 1]);
        parts.push({ step,before,flags,index,offers });
        requireThat(probes.length <= 12000,"Too many live-work paths");
      }
    }
  }
  const possible = solve(header,probes);
  const rows = new Map([["init",initial]]);
  for (const row of rows.values()) for (const { step,before,flags,index,offers } of parts) {
    if (!possible[index] || row.tag !== step.h.from || before !== row.flags) continue;
    const live = new Set(preserve(step,row));
    for (const [name,i] of offers) if (!possible[i]) live.add(name);
    const next = { tag:step.r.to, flags, live:[...live].sort() };
    rows.set(JSON.stringify(next),next);
    requireThat(rows.size <= 256,"Too many distinct profiles of live work");
  }
  rows.delete("init");
  return [...rows.values()];
}

// Check closure from scratch. Every possible initialization and handler
// step ending in a nonterminal state must land in at least one row.
// Unknown post-state bits range freely. No transition may use an
// ignored response as evidence that another handler will run.
function closure({ states,routes,header },rows) {
  for (const row of rows) {
    const s = states.get(row.tag);
    requireThat(s && same(Object.keys(row.flags),s.keys) && Object.values(row.flags).every(b => typeof b === "boolean") &&
      row.live.every(t => s.known.has(t)),"Invalid claim on live work");
  }
  const checks = [];
  let length = 0;
  for (const step of routes) {
    const { h,r,guard,post,supply } = step;
    for (const before of [initial,...rows]) {
      if (before.tag !== h.from) continue;
      const kept = preserve(step,before);
      const fits = rows.filter(s => s.tag === r.to).map(s => and([value(s.flags,post),
        ...s.live.filter(t => !kept.includes(t)).map(t => supply.get(t) ?? "false")]));
      const {at,good}=inductiveStep(value(before.flags,h.vars),guard,or(fits));
      const bad=and([at,not(good)]);
      requireThat((length += bad.length) < (16 << 20),"Live-work closure too large");
      checks.push(bad);
    }
  }
  return header + "\n(assert " + or(checks) + ")\n(check-sat)\n";
}

// It suffices for one covered source per possible final configuration
// to remain serviceable. For instance, a timer alone can discharge a
// state which also has a pending request. Enumerate small minimal sets
// or fall back to shrinking the set of all names.
function delivery(rows,gaps) {
  const needs = rows.filter(r => !gaps.some(g => g.tag === r.tag)).map(r => r.live).sort((a,b) => a.length-b.length);
  const fits = names => needs.every(group => group.some(t => names.includes(t)));
  const prefer = (a,b) => a.length - b.length ||
    b.filter(t => t.startsWith("after ")).length - a.filter(t => t.startsWith("after ")).length;
  let choices = [[]], complete = true;
  for (const group of needs) {
    if (choices.length * group.length > 256) {
      complete = false;
      let picked = [...new Set(needs.flat())];
      for (const t of picked) {
        const rest = picked.filter(k => k !== t);
        if (fits(rest)) picked = rest;
      }
      choices = [picked];
      break;
    }
    const more = choices.flatMap(c => group.some(t => c.includes(t)) ? [c] : group.map(t => [...c,t]));
    choices = [];
    for (const c of more.sort(prefer)) if (!choices.some(s => s.every(t => c.includes(t)))) choices.push(c);
  }
  requireThat(choices.length && choices.every(fits),"Incomplete source of future work");
  return { choices:choices.sort(prefer), complete };
}

// The caller must discharge every additional premise in the same
// certificate. A query alone carries no positive evidence.
export function workQuery(p,plan,rows,premises) {
  return closure(model(p,plan,premises),rows);
}

function certify(m,rows) {
  const script=closure(m,rows);
  requireThat(z3(script)==="unsat","Live work is not preserved");
  return script;
}

export function liveCertificate(p,plan,rows) {
  return certify(model(p,plan),rows);
}

export function liveWork(compiler,p,out) {
  try {
    const plan = inductionPlan(compiler,p.info.file,p.info.digest);
    const m = model(p,plan);
    const rows = discover(m);
    const script = certify(m,rows);
    const proof = {digest:hash(script),expected:["unsat"]};
    const gaps = [...new Set(rows.filter(r => !r.live.length).map(r => r.tag))].map(tag =>
      ({ tag,callers:m.states.get(tag).callers }));
    const kinds = [...new Set(rows.flatMap(r => r.live.map(t => m.states.get(r.tag).known.get(t))))];
    const coverage = !gaps.length ? "active" : gaps.every(g => g.callers.length) ? "caller" : "open";
    const local = p.machine.local?.role === "task" ? p.machine.local.operation : undefined;
    const choices = delivery(rows,gaps);
    if (out) {
      proof.file = "live-work.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    return { status:"proved", coverage, digest:plan.digest, proof, rows,kinds,gaps, ...(local && { local }), delivery:choices,
      scope:"After each successful decision of a fresh instance, each nonterminal state has a listed lower bound on work whose legal responses have handlers in that state.",
      conditions:"Choose one delivery set. Each live request or local call on those routes must eventually receive a valid reply that commits. Listed active timers must eventually fire and commit. A later handled step may supersede any of them.",
      limit:"The source, scalar projection, protocol, persistence semantics and Z3 are trusted. A gap can be spurious. No migration, outside store edits, clock progress, delivery or successful handling is proved." };
  } catch (e) { return { status:"unverified", error:e.message.slice(0,280) }; }
}

// Check the actual generated frame after all immediate FIFO replays.
// A concrete store may have strictly more work than its abstract row.
export function missingWork(proof,step,stats) {
  if (proof?.status !== "proved" || step.observation.done) return;
  const { state,pending,timers,waiting } = step.frame;
  const actual = new Set([...pending.map(c => c.kind),...timers.map(t => alarm(t.name))]);
  if (waiting) actual.add(waiting.operation);
  for (const row of proof.rows) {
    if (state.tag !== row.tag || !row.live.every(t => actual.has(t))) continue;
    if (Object.keys(row.flags).some(k => observed({ saved:state.value },k) !== row.flags[k])) continue;
    stats.liveWork = (stats.liveWork ?? 0) + 1;
    return;
  }
  return { check:"live work", tag:state.tag, actual:[...actual], reason:"No proved lower bound matches this committed state" };
}

export function printLiveWork(work,ranking,log = console.log) {
  if (work?.status === "unverified") { log("  Could not verify remaining work.", work.error); return; }
  if (work?.status !== "proved" || !work.rows.length) return;
  if (!work.gaps.length) log("  Every nonterminal step leaves live work with a handler.");
  const [first,second] = work.delivery.choices;
  if (first.length) {
    const timer = name => name.startsWith("after ");
    const kind = t => timer(t) ? "timer" : t === work.local ? "local" : "remote";
    const either = work.delivery.choices.length === 2 && first.length === 1 && second.length === 1 &&
      kind(first[0]) !== kind(second[0]);
    const routes = either ? [first[0],second[0]] : first;
    const remote = routes.filter(t => !timer(t) && t !== work.local);
    const alarms = routes.filter(timer).map(t => t.slice(6));
    log("  For work that a later handler does not cancel, assume " + (either ? "either condition." : "the following."));
    if (remote.length) {
      log("    Every request on " + remote.join(", ") + " eventually gets a reply whose handler commits. A handled timeout counts.");
      if (ranking?.sufficient === "service") log("    Timeouts alone cannot satisfy the separate service condition.");
    }
    if (routes.includes(work.local)) {
      log("    Each local call to " + work.local + " eventually gets a reply whose handler commits.");
    }
    if (alarms.length) log("    Each timer named " + alarms.join(", ") + " eventually fires and its handler commits.");
    if (!either && second) log("    Alternative sets of delivery assumptions appear in --json.");
  }
  const finite = ranking?.sufficient && ["proved","conditional"].includes(ranking.status);
  if (!work.gaps.length) {
    log(finite ? "  Under these assumptions a successful start eventually reaches a terminal tag. That can include failure." :
      "  Under these assumptions the instance reaches a terminal tag or keeps committing steps forever.");
  } else {
    log("  If handlers stop before a terminal tag, the final state must be one of these.");
    for (const g of work.gaps) log("    " + g.tag +
      (g.callers.length ? " handles " + g.callers.join(", ") + "." : " has no proved next step."));
    for (const row of work.callerExits?.rows ?? []) {
      const exits=work.callerExits;
      const digest=exits.status==="sampled" && exits.digest===work.digest && work.digest;
      if (row.closed) log("    "+callerWaitText(row,true,digest));
      if (exits.status==="sampled")
        for (const line of timerExitLines(row.exit?.completion)) log("    "+line);
    }
    if (work.callerExits?.status==="sampled" && work.callerExits.cycle)
      for (const line of cycleLines(work.callerExits.cycle)) log("    "+line);
  }
}

// Auxiliary induction for bounds on request fields. The history variables
// describe the last *handled* occurrence of each selected input. They are
// proof variables only and never change the program or its durable state.
import { and, holds, numeric } from "./induction-logic.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { requireThat, same } from "./load.mjs";

// Source arithmetic suggests margins and factors. Never use the hints as
// premises. A missed hint can lose a fact but cannot remove a transition.
function arithmetic(plan) {
  const numbers = new Set(plan.handlers.flatMap(h => Object.entries({ ...h.shape, ...h.slots })
    .filter(([,t]) => numeric(t)).map(([k]) => h.vars[k])));
  const offsets = new Set([0, 1]), factors = new Set();
  for (const line of plan.smt.split("\n")) {
    const [id,...args] = line.match(/\b[tx]\d+\b/g) ?? [];
    if (!id?.startsWith("t") || !args.some(x => numbers.has(x))) continue;
    numbers.add(id);
    const [,op,left,right] = line.match(/\(([+*-]) (\w+) (\w+)\)/) ?? [];
    for (const n of [Number(left),Number(right)]) {
      if (!Number.isSafeInteger(n) || n <= 1 || n > 1_000_000) continue;
      const pool = op === "*" ? factors : offsets;
      if (pool.size < 8) pool.add(n);
    }
  }
  // A reserve and a tolerance can be expressed in separate helpers.
  const terms = [...offsets];
  for (const a of terms) for (const b of terms) if (a > 1 && b > 1 && offsets.size < 12) offsets.add(a+b);
  return { shifts: [...offsets].flatMap(n => n ? [n,-n] : [0]), factors: [...factors] };
}

const scalar = (key, type) => numeric(type) && !key.includes("#");
const residue = (a, n) => `mod(${a},${n})`;
const latest = ({event,source}) => event === undefined ? source : `last(${event ?? "init"},${source})`;
const seen = ref => "seen:" + latest(ref);
const payload = /^([^#]+)\.#(Some|Ok|Err)(?:\.[^#]+)?$/;

// A backward slice suggests vocabulary only. Start from every send and
// chase saved fields through prior choices, including stays and loops.
function vocabulary(plan, steps) {
  const read = dependencies(plan.smt), incoming = Map.groupBy(steps, s => s.r.to);
  const sources = new Map(), needed = new Map(plan.states.map(s => [s.tag,new Set()]));
  const byOperation = Map.groupBy(steps.flatMap(step => step.r.sends.map(send => ({ step, send }))),
    site => site.send.operation);
  const goals = [];
  for (const [operation, sites] of byOperation) {
    const { shape, kind } = sites[0].send;
    if (!sites.every(x => x.send.kind === kind && same(x.send.shape, shape))) continue;
    for (const [field,type] of Object.entries(shape)) {
      if (!scalar(field, type)) continue;
      requireThat(goals.length < 64, "Too many numeric request fields");
      const refs = new Map(), visited = new Set();
      const work = sites.map(({ step,send }) => [step, send.fields[field], send.when]);
      while (work.length) {
        const [{ h, r }, ...exprs] = work.pop();
        for (const [source,t] of read(h, [...exprs, r.when].filter(Boolean))) {
          if (!numeric(t)) continue;
          if (/^saved(\.|$)/.test(source)) {
            if (source.includes("#") && !payload.test(source)) continue;
            const pair = h.from + ":" + source;
            if (visited.has(pair)) continue;
            visited.add(pair);
            needed.get(h.from).add(source);
            for (const next of incoming.get(h.from) ?? []) work.push([next,next.r.updates[source]]);
          } else if (!source.includes("#") && /^(start\.|init\.|input(\.|$))/.test(source)) {
            const ref = source.startsWith("start.") ? { source } : { source, event: h.event };
            refs.set(latest(ref), ref);
            sources.set(latest(ref), ref);
            requireThat(sources.size <= 32, "Too many numeric inputs to requests");
          }
        }
      }
      goals.push({ operation, kind, field, sites, refs: [...refs.values()] });
    }
  }
  return { goals, needed, sources };
}

export function hypotheses(refs, { shifts, factors }) {
  return [
    ...refs.flatMap(ref => shifts.flatMap(shift => ["<=",">="].map(op => ({ op, ...ref, shift })))),
    ...factors.map(factor => ({ op:"multipleOf", factor })),
  ];
}

export function relation(field, fact) {
  const { op, factor, shift } = fact;
  if (op === "multipleOf") return { a: residue(field, factor), op:"==", b:0 };
  return { a:field, op, b:latest(fact), shift };
}

export function available(vars, fact) {
  return fact.event === undefined ? "true" : vars[seen(fact)] ?? "false";
}

export function residues(vars, fields, { factors }) {
  for (const field of fields) if (vars[field] !== undefined) {
    for (const n of factors) vars[residue(field, n)] = `(mod ${vars[field]} ${n})`;
  }
  return vars;
}

// A payload fact is conditional on its constructor. On a transition
// lacking the payload projection the implication can only hold if the
// matching constructor is absent. A missing tag cannot prove either.
function decorate(state, vars, hints, before) {
  if (before) for (const key of state.fields) requireThat(vars[key] !== undefined, "Missing saved field");
  residues(vars,state.fields,hints);
  for (const { id, tag, test, fact } of state.conditions) {
    requireThat(!before || vars[tag] !== undefined, "Missing saved constructor");
    if (vars[tag] !== undefined) vars[id] = "(=> " + holds(vars,{ a:tag, op:"==", b:test }) +
      " " + holds(vars,fact) + ")";
  }
}

export function historyModel(plan, retry = []) {
  const steps = plan.handlers.flatMap(h => h.routes.map(r => ({ h, r })));
  const { goals, needed, sources } = vocabulary(plan, steps);
  if (!goals.length) return;
  const hints = arithmetic(plan);
  // A prior version can suggest a number missing from this version's
  // arithmetic. Every term and type still comes from the new program.
  requireThat(retry.length <= 64, "Too many request limits to recheck");
  for (const { fact:{ shift,factor } } of retry) {
    if (Number.isSafeInteger(shift) && !hints.shifts.includes(shift)) hints.shifts.push(shift);
    if (Number.isSafeInteger(factor) && factor > 1 && !hints.factors.includes(factor)) hints.factors.push(factor);
  }
  if (!(sources.size || hints.factors.length)) return;
  const refs = [...sources.values()], history = refs.filter(ref => ref.event !== undefined);
  const candidates = hypotheses(refs, hints);
  const states = new Map();
  let guesses = 0;
  for (const [tag,fields] of needed) {
    guesses += fields.size * candidates.length + history.length;
    requireThat(guesses <= 8000, "Too many request history candidates");
    const flags = history.map(ref => ({ a:seen(ref), op:"==", b:true }));
    const facts = [...flags], conditions = [], arms = new Set();
    for (const field of fields) {
      const [,root,variant] = field.match(payload) ?? [];
      const tests = candidates.map(f => relation(field,f));
      if (!root) { facts.push(...tests); continue; }
      // The state may predate the first reading, but the selected
      // constructor may require one. Prove its presence separately.
      const arm = root + ".#" + variant;
      if (!arms.has(arm)) {
        arms.add(arm);
        guesses += flags.length;
        requireThat(guesses <= 8000, "Too many request history candidates");
        tests.push(...flags);
      }
      for (const fact of tests) {
        const id = "selected:" + conditions.length;
        conditions.push({ id, tag:root + (variant === "Some" ? ".#isSome" : ".#isOk"), test:variant !== "Err", fact });
        facts.push({ a:id, op:"==", b:true });
      }
    }
    states.set(tag, { tag, facts, fields, conditions, excluded:true });
  }
  let header = plan.smt;
  for (const [i,ref] of history.entries()) {
    header += `; history${i} = ${latest(ref)}, has${i} = ${seen(ref)}\n` +
      `(declare-const history${i} Int)\n(declare-const has${i} Bool)\n`;
  }
  let tests = 0;
  for (const [i,step] of steps.entries()) {
    const { h, r } = step;
    tests += (states.get(h.from)?.conditions.length ?? 0) + states.get(r.to).conditions.length;
    requireThat(tests <= 40000, "Too many conditional history tests");
    const pre = { ...h.vars }, post = { ...r.updates };
    for (const k of Object.keys(plan.context)) {
      requireThat(h.vars[k] !== undefined, "Missing start field");
      post[k] = h.vars[k];
    }
    for (const [j,ref] of history.entries()) {
      const key = latest(ref), flag = seen(ref);
      if (h.from !== null) {
        pre[key] = "history" + j;
        pre[flag] = "has" + j;
      }
      // A missing projection on the next occurrence must forget the old
      // reading. Both the value and its presence are required at the send.
      const term = ref.event === h.event ? h.vars[ref.source] : pre[key];
      if (term !== undefined) post[key] = term;
      post[flag] = term === undefined ? "false" : ref.event === h.event ? "true" : pre[flag];
    }
    if (h.from !== null) decorate(states.get(h.from), pre, hints, true);
    decorate(states.get(r.to), post, hints, false);
    // Only checked incoming values. In particular, no assumption that an
    // outgoing request passes an enforcement rule or that its caller replies.
    Object.assign(step, { id:"limitStep" + i, pre, post, guard:and([h.domain,h.valid,r.when]) });
  }
  return { header, states, steps, operations:[], rules:[], goals, hints };
}

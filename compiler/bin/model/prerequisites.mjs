// A necessary condition on one decision. Group all the ways to enter
// that state or queue that operation in the same handler. One path is
// enough to refute a proposed condition. No evidence of sufficiency.
import { and, or, compact, holds, invariant, numeric, tagSlot } from "./induction-logic.mjs";
import { dependencies } from "./numeric-thresholds.mjs";

const limit = { names: 12, guesses: 6000, steps: 1024 };

function* guesses(fields, numbers) {
  for (const [i, [a, type]] of fields.entries()) {
    if (type === "Bool") for (const b of [true, false]) yield { a, op: "==", b };
    if (tagSlot(a)) continue;
    if (numeric(type)) for (const b of numbers) {
      if (b > 0 || type !== "Nat") yield { a, op: ">=", b };
      yield { a, op: "<=", b };
    }
    for (const [b, ty] of fields.slice(i + 1)) {
      if (tagSlot(b)) continue;
      if (ty !== type && !(numeric(type) && numeric(ty))) continue;
      for (const op of ["==", "!="]) yield { a, op, b };
      if (type === "Bool") for (const op of ["or", "orNot"]) yield { a, op, b };
      if (numeric(type) || type === "Instant" || type === "Duration") {
        for (const op of ["<", ">", "<=", ">="]) yield { a, op, b };
        if (numeric(type)) for (const n of numbers) {
          yield { a, plus: b, op: ">=", b: n };
          yield { a, plus: b, op: "<=", b: n };
        }
      }
    }
  }
}

// A literal or equality can already rule out the missing assignment.
// Use the same test when comparing two independently proved fact lists.
export function redundantBoolean(f, facts) {
  if (f.op === "forbids") {
    // A three-field condition adds nothing if a smaller fact already
    // rules out the same assignment. Only consult these three flags.
    const word=new Map([[f.a,f.values[0]],[f.b,f.values[1]],[f.c,f.values[2]]]);
    return facts.some(g=>{
      if (g===f) return false;
      const a=word.get(g.a), b=typeof g.b==="boolean"?g.b:word.get(g.b);
      if (a===undefined || b===undefined) return false;
      if (g.op==="forbids") return a===g.values[0] && b===g.values[1] && word.get(g.c)===g.values[2];
      return g.op==="==" && a!==b || g.op==="!=" && a===b ||
        g.op==="or" && !a && !b || g.op==="orNot" && a && b || g.op==="implies" && a && !b;
    });
  }
  if (f.op === "implies") return facts.some(g => g.op === "==" && (
    g.a === f.a && (g.b === false || g.b === f.b) ||
    g.a === f.b && (g.b === true || g.b === f.a)));
  if (f.op === "or" || f.op === "orNot")
    return facts.some(g => [f.a,f.b].includes(g.a) && g.op === "==" && g.b === (f.op === "or"));
  return false;
}

function compress(facts, known) {
  const fs = compact(facts);
  // Remove weaker presentations of the same comparison.
  return fs.filter(f => {
    if (typeof f.b === "string") {
      if (redundantBoolean(f,fs)) return false;
    }
    if (f.plus) {
      const bound = k => [...fs, ...known].find(g => g.a === k && !g.plus && g.op === f.op && typeof g.b === "number")?.b;
      const sum = bound(f.a) + bound(f.plus);
      if (Number.isSafeInteger(sum) && (f.op === "<=" ? sum <= f.b : sum >= f.b)) return false;
    }
    return true;
  });
}

// A relation about a payload must establish that the payload exists.
// An absent constructor has no number, string or inner tag to inspect.
export function activePayload(vars,keys,claim) {
  const selected = new Set();
  for (const k of keys) if (typeof k === "string") {
    for (const part of k.matchAll(/\.#(Some|Ok|Err|as_(\w+))(?=\.|$)/g)) {
      const tag = part[2] ? ".#is_" + part[2] : part[1] === "Some" ? ".#isSome" : ".#isOk";
      const test = vars[k.slice(0,part.index) + tag];
      if (!test) return "false";
      selected.add(part[1] === "Err" ? "(not " + test + ")" : test);
    }
  }
  return selected.size ? and([...selected,claim]) : claim;
}

function requirement(vars,f) {
  return activePayload(vars,[f.a,f.b,f.c,f.plus],holds(vars,f));
}

function groups(model) {
  const map = new Map();
  for (const s of model.steps) {
    const { h, r } = s;
    if (model.states.get(h.from)?.excluded) continue;
    const add = (kind, target, line, when = "true") => {
      const k = JSON.stringify([h.from, h.event, kind, target]);
      if (!map.has(k)) map.set(k, { from: h.from, event: h.event, kind, target, parts: [] });
      map.get(k).parts.push({ s, line, when });
    };
    if (r.entered) add("entry", r.to, r.line);
    for (const send of r.sends) add("request", send.operation, send.line, send.when);
  }
  return [...map.values()].filter(g => g.parts.some(({ s, when }) => s.r.when !== "true" || when !== "true"));
}

export function prerequisites(model, check, stats) {
  const used = dependencies(model.header);
  const pending = [], questions = [], selected = [];
  const totals = stats.prerequisites = { groups: 0, skipped: 0, guesses: 0, proved: 0 };
  let prefix = model.header;
  for (const s of model.steps) {
    const before = invariant(model.states.get(s.h.from), s.pre);
    prefix += "(define-fun " + s.id + " () Bool " + and([s.guard, before]) + ")\n";
  }
  for (const { parts, ...key } of groups(model)) {
    totals.groups++;
    const { h, pre } = parts[0].s;
    const fields = used(h, parts.flatMap(({ s,when }) => [s.r.when,when]));
    if (fields.length > limit.names || parts.length > limit.steps ||
        !parts.every(p => p.s.h === h)) { totals.skipped++; continue; }
    const options = [...guesses(fields, model.numbers)];
    if (totals.guesses + options.length > limit.guesses) { totals.skipped++; continue; }
    totals.guesses += options.length;
    selected.push({ h, pre, parts, fields, key, options });
  }
  // Reserve space for all original groups before spending any remaining
  // budget on new probes. A skipped number never drops a route.
  for (const { parts,fields,options } of selected) {
    const extra = model.hints.extra(parts.map(p => p.s.r));
    for (const f of guesses(fields,extra)) if (Number.isSafeInteger(f.b)) {
      if (totals.guesses >= limit.guesses) { model.hints.stats.truncated++; break; }
      options.push(f);
      totals.guesses++;
    }
  }
  // Reuse the Boolean pairs already selected for disjunction. Spend
  // only spare slots, and always test both directions as a pair.
  for (const {options} of selected) {
    for (const { a,b } of options.filter(f => f.op === "or")) {
      if (totals.guesses + 2 > limit.guesses) {
        totals.skippedImplications = (totals.skippedImplications ?? 0) + 2;
        continue;
      }
      options.push({a,op:"implies",b},{a:b,op:"implies",b:a});
      totals.guesses+=2;
    }
  }
  // Check all eight assignments only for a terminal reply depending
  // on exactly three plain input flags. Never enumerate triples of a
  // larger record. Keep the original probe budgets ahead of these.
  for (const {h,pre,parts,fields,key,options} of selected) {
    if (key.kind==="entry" && model.terminals.has(key.target) && h.event?.includes("::")) {
      const flags=fields.filter(([k,t])=>t==="Bool" && k.startsWith("input.") && !k.includes("#")).map(([k])=>k).sort();
      if (flags.length===3) {
        if (totals.guesses+8<=limit.guesses) {
          const [a,b,c]=flags;
          for (let w=0;w<8;w++) options.push({a,b,c,op:"forbids",values:[!!(w&1),!!(w&2),!!(w&4)]});
          totals.guesses+=8;
        } else totals.skippedTriples=(totals.skippedTriples??0)+8;
      }
    }
    const id = "group" + pending.length;
    const any = or(parts.map(({ s, when }) => and([s.id, when])));
    prefix += "(define-fun " + id + " () Bool " + any + ")\n";
    const offset = questions.push(id);
    for (const f of options) questions.push(and([id, "(not " + requirement(pre, f) + ")"]));
    const lines = [...new Set(parts.map(p => p.line))].sort((a,b) => a - b);
    pending.push({ h, key: { ...key, lines }, pre, options, offset });
  }
  if (!questions.length) return [];
  const answers = check(prefix, questions);
  const additional = [];
  for (const row of pending) {
    row.excluded = !answers[row.offset - 1];
    if (row.excluded) continue;
    // Suppress facts already guaranteed on arrival at this handler.
    const initial = and([row.h.domain, invariant(model.states.get(row.h.from), row.pre)]);
    row.candidates = row.options.filter((_, i) => !answers[row.offset + i]);
    row.first = additional.length;
    for (const f of row.candidates) additional.push(and([initial, "(not " + requirement(row.pre, f) + ")"]));
  }
  const newFacts = additional.length ? check(model.header, additional) : [];
  return pending.map(row => {
    const known = model.states.get(row.h.from)?.facts ?? [];
    const facts = row.excluded ? [] : compress(row.candidates.filter((_, i) => newFacts[row.first + i]), known);
    totals.proved += facts.length;
    return { ...row.key, terminal: row.key.kind === "entry" && model.terminals.has(row.key.target),
      excluded: row.excluded, facts };
  }).filter(r => r.excluded || r.facts.length);
}

// Reconstruct membership from the actual path and the reported claim.
// This pass never reads the candidate set or the answers used to prune it.
export function obligations(rules, h, r, pre) {
  const checks = [];
  for (const rule of rules) {
    if (rule.from !== h.from || rule.event !== h.event) continue;
    const claim = rule.excluded ? "false" : and(rule.facts.map(f => requirement(pre, f)));
    if (rule.kind === "entry") {
      if (r.entered && r.to === rule.target) checks.push(claim);
    } else {
      for (const send of r.sends) if (send.operation === rule.target) {
        checks.push("(=> " + send.when + " " + claim + ")");
      }
    }
  }
  return checks;
}

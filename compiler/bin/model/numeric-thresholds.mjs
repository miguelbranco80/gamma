// Ask for candidate numbers. The first pass omits previous states, type
// ranges and successful evaluation. An incorrect optimizer answer cannot
// add a fact. Induction and the final all-path query must prove each one.
import { and, invariant, numeric } from "./induction-logic.mjs";

const cap = { objectives: 256, numbers: 16, fields: 12, bytes: 2 << 20 };
const identifier = /\b[tx]\d+\b/g;

export function dependencies(header) {
  const inputs = new Map();
  for (const line of header.split("\n")) {
    const [id, ...args] = line.match(identifier) ?? [];
    if (!id?.startsWith("t")) continue;
    inputs.set(id, new Set(args.flatMap(k => [...(inputs.get(k) ?? [k])])));
  }
  return (h, tests) => {
    const ids = new Set(tests.flatMap(t => (t.match(identifier) ?? []).flatMap(k => [...(inputs.get(k) ?? [k])])));
    return Object.entries({ ...h.shape, ...h.slots }).filter(([k]) => ids.has(h.vars[k]));
  };
}

function probe(plan, solve, stats, found, all, prior) {
  const jobs = new Map(), used = dependencies(plan.smt);
  const shapes = new Map(plan.states.map(s => [s.tag,s.shape]));
  // Optimize the fields involved in this test, including their pairwise
  // sums and computed next values. For example, "x + 17 > 2912" can
  // suggest 2896 even when that number never occurs in the source.
  for (const h of plan.handlers) for (const r of h.routes) {
    if (prior && !prior.has(h)) continue;
    const conditions = new Set([r.when]);
    for (const send of r.sends) if (send.when !== "true") conditions.add(and([r.when,send.when]));
    for (const condition of conditions) {
      const ids = used(h,[condition]).filter(([,type]) => numeric(type)).map(([k]) => h.vars[k]);
      const values = new Set(ids);
      for (const [k,x] of Object.entries(r.updates)) if (numeric(shapes.get(r.to)?.[k]) &&
          (!/^x\d+$/.test(x) || ids.includes(x))) values.add(x);
      if (ids.length > cap.fields) stats.truncated++;
      for (const [i,x] of ids.slice(0,cap.fields).entries())
        for (const y of ids.slice(0,i)) values.add("(+ " + x + " " + y + ")");
      if (!values.size) continue;
      const test = prior ? and([condition,prior.get(h)]) : condition;
      if (!jobs.has(test)) jobs.set(test, { terms:new Set(), routes:new Set() });
      const job = jobs.get(test);
      job.routes.add(r);
      for (const term of values) job.terms.add(term);
    }
  }
  optimize(plan.smt, jobs, solve, stats, found, all);
  if (!prior) return;

  // A copied input can have a large bound even when the handler never
  // compares it. Spend only leftover objectives on these proposals.
  // Keep them separate so a timeout cannot erase earlier answers.
  const inputs = new Map();
  for (const h of plan.handlers) {
    if (!h.inputNumbers) continue;
    const fields = used(h, [h.inputNumbers]).filter(([,type]) => numeric(type));
    if (fields.length > cap.fields) stats.truncated++;
    const terms = new Set(fields.slice(0, cap.fields).map(([k]) => h.vars[k]));
    if (terms.size) inputs.set(h.inputNumbers, { terms, routes: [], caller: true });
  }
  if (inputs.size) optimize(plan.smt, inputs, solve, stats, found, all);
}

function optimize(header, jobs, solve, stats, found, all) {
  let query = "(set-option :opt.priority box)\n" + header;
  const keys = [];
  for (const [condition, job] of jobs) {
    if (stats.objectives + 2 * job.terms.size > cap.objectives || query.length >= cap.bytes) { stats.skipped++; continue; }
    query += "(echo \"bounds\")\n(push 1)\n(assert " + condition + ")\n";
    let i = 0;
    for (const term of job.terms) {
      const name = "probe" + i++;
      query += "(declare-const " + name + " Int)\n(assert (= " + name + " " + term + "))\n" +
        "(minimize " + name + ")\n(maximize " + name + ")\n";
    }
    query += "(check-sat)\n(get-objectives)\n(pop 1)\n";
    stats.objectives += 2 * job.terms.size;
    keys.push(job);
  }

  if (keys.length) {
    let rows = [];
    if (query.length < cap.bytes) {
      try { rows = solve(query).replaceAll("\r","").split("bounds\n").slice(1); }
      catch { /* Timeout or unsupported optimizer. Keep the ordinary vocabulary. */ }
    }
    if (rows.length !== keys.length) stats.unknown += keys.length;
    else for (const [i,row] of rows.entries()) {
      if (row.startsWith("unsat\n")) continue;
      if (!row.startsWith("sat\n")) { stats.unknown++; continue; }
      const objectives = [...row.matchAll(/^\s*\(probe\d+ (.+)\)$/gm)];
      if (objectives.length !== 2 * keys[i].terms.size) { stats.unknown++; continue; }
      for (const [,value] of objectives) {
        if (value.includes("oo")) continue; // no finite endpoint
        const n = Number(value.replace(/^\(- (\d+)\)$/,"-$1"));
        if (!Number.isSafeInteger(n)) { stats.truncated++; continue; }
        if (keys[i].caller && Math.abs(n) === Number.MAX_SAFE_INTEGER) continue;
        all.add(n);
        for (const r of keys[i].routes) {
          if (!found.has(r)) found.set(r,new Set());
          found.get(r).add(n);
        }
      }
    }
  }
}

export function thresholds(plan, known, solve) {
  const stats = { objectives:0, skipped:0, unknown:0, truncated:0 };
  const found = new Map(), all = new Set();
  probe(plan,solve,stats,found,all);
  function extra(routes, { propagate, counts } = {}) {
    const values = new Set(routes.flatMap(r => [...(found.get(r) ?? [])]));
    if (propagate) {
      // A threshold in one state may bound a counter or a renamed
      // saved field several steps later. Keep direct candidates first.
      for (const n of all) values.add(n);
      if (counts) for (const n of all) for (const m of [n-1,n+1]) if (Number.isSafeInteger(m) && m >= 0) values.add(m);
    }
    const fresh = [...values].filter(n => !known.includes(n));
    if (fresh.length > cap.numbers) stats.truncated++;
    return fresh.slice(0,cap.numbers);
  }
  // One optional second pass proposes offsets and comparisons involving
  // values saved in an earlier decision. Keep the same objective cap.
  function refine(model, remaining) {
    const prior = new Map();
    for (const { h,pre } of model.steps) {
      const state = model.states.get(h.from);
      if (state && !state.excluded && state.facts.some(f => numeric(h.shape[f.a])))
        prior.set(h,invariant(state,pre));
    }
    if (!prior.size && !plan.handlers.some(h => h.inputNumbers)) return [];
    if (remaining < cap.objectives - stats.objectives) { stats.skipped++; return []; }
    const seen = new Set([...known, ...all]);
    probe({ ...plan,smt:model.header },solve,stats,found,all,prior);
    const added = [...all].filter(n => !seen.has(n));
    if (added.length > cap.numbers) stats.truncated++;
    return added.slice(0,cap.numbers);
  }
  return { stats, extra, refine };
}

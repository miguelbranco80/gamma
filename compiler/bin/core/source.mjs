// Passive counters for conservative source claims. Spurious deliveries
// and failed decisions may widen this projection. Its entry and updates
// come from the same graph as the runtime product.
import { bind, decisions } from "./graph.mjs";
import { inductRelations, relationCertificate } from "./proof.mjs";
import { hash, requireThat, same } from "../model/load.mjs";
import { and, numeric, invariant, tagSlot } from "../model/induction-logic.mjs";
import { thresholds as numericThresholds } from "../model/numeric-thresholds.mjs";
import { prerequisites } from "../model/prerequisites.mjs";
import { caps, count, handled, saved, invoke,
  relationCandidates as candidates, countThresholds as thresholds } from "../model/relations.mjs";

const answer = event => event?.includes("::") ? event.split("::")[0] : null;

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

function prepare(plan, conditions) {
  const graph = decisions(plan);
  let header = conditions?.header ?? plan.smt;
  const { edges } = graph;
  const methods = edges.flatMap(({ r }) => r.sends.map(s => [s.operation, s.kind]));
  const operations = [...new Map(methods)].map(([operation, kind]) => ({ operation, kind }));
  requireThat(plan.states.length <= caps.states && edges.length <= caps.paths &&
    operations.length <= caps.methods, "Inductive analysis budget exceeded");
  for (const op of operations) {
    const causes = new Set(edges.filter(s => s.r.sends.some(x => x.operation === op.operation)).map(s => answer(s.h.event)));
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
  const incoming = Map.groupBy(edges,s => s.r.to);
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
  const inputs = new Map(graph.nodes.map(node=>[node,{ ...node.h.vars }]));
  const steps = bind(graph,inputs,(edge,pre,post,j) => {
    // Forgetting success and delivery requirements admits more steps.
    // A caller restriction is allowed only with its own implication check.
    const { h,r,route,node } = edge;
    const assumptions = [route];
    if (conditions) assumptions.push(conditions.domains[node.index]);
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
    return { guard:and(assumptions), id:"s"+j };
  });
  const admissions = plan.handlers.filter(h => h.inputNumbers);
  requireThat(admissions.every(h => h.from !== null && plan.callers.includes(h.event) &&
    !plan.timers.some(t => t.event === h.event) && h.valid), "Expected a validated caller payload");
  const enabled = new Map(graph.nodes.map(n=>[n,n.h.valid]));
  return { graph, inputs, enabled, header, states, steps, operations, numbers, guesses, hints, skippedTags, admissions,
    terminals: new Set(plan.states.filter(s => s.terminal).map(s => s.tag)) };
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
  if (hash(relationCertificate(model))!==facts.proof.digest) return;
  const before=new Map(model.steps.map(({h,pre})=>[h,invariant(model.states.get(h.from),pre)]));
  return {header:model.header,before,digest:facts.proof.digest};
}

function refine(model,stats) {
  const { graph:{plan}, states, guesses } = model;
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
  }
  return stats.guesses > guesses;
}

export function sourceModel(plan,out,{statesOnly,evaluationsOnly,conditions}) {
  requireThat(!conditions || (statesOnly && conditions.domains.length === plan.handlers.length &&
    conditions.domains.every(x=>typeof x==="string")), "Missing reply admission conditions");
  const model = prepare(plan,conditions);
  model.replyChecks = conditions?.checks;
  const { stats,proof } = inductRelations(model,out,statesOnly ? "witness-states.smt2" : "induction.smt2",{
    initial:{ thresholds:model.hints.stats, checks:model.hints.stats.objectives },
    refine,
    conclude(m,check,stats) {
      m.rules = statesOnly || evaluationsOnly ? [] : prerequisites(m,check,stats);
    }
  });
  return {model,stats,proof};
}

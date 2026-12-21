// One attempted reaction at a time. Guards for a successful step must
// never leak into the question "could evaluation fail at this site?".
import { checkEffects } from "../model/decision-coverage.mjs";
import { and, numeric, tagSlot, holds } from "../model/induction-logic.mjs";
import { caps,relationCandidates } from "../model/relations.mjs";
import { requireThat } from "../model/load.mjs";
import { delivery } from "./delivery.mjs";
import { world } from "./world.mjs";
import { declarations,words } from "./text.mjs";

export const not = x => "(not " + x + ")";
export const eq = (a,b) => "(= " + a + " " + b + ")";
export const implies = (a,b) => "(=> " + a + " " + b + ")";
export const choose = (c,a,b) => c === "true" ? a : c === "false" ? b : `(ite ${c} ${a} ${b})`;
export const fields = s => ({ ...s.shape, ...s.slots });
export const sort = t => t === "Bool" ? "Bool" : "Int"; // includes abstract text identities

// Every projection consumes this inventory. A broad source proof allows
// spurious deliveries and failed steps. A runtime proof may restrict the
// same edges to admissible, successfully evaluated decisions.
export function decisions(plan) {
  checkEffects(plan);
  const nodes = [], edges = [], sites = [];
  const states = new Map(plan.states.map(s => [s.tag, s]));
  requireThat(states.size === plan.states.length && !states.has(null), "Invalid state inventory");
  requireThat(states.size <= caps.states, "Decision state budget exceeded");
  for (const [index, h] of plan.handlers.entries()) {
    requireThat(index === 0 ? h.from === null : states.has(h.from), "Unknown source state");
    requireThat(Array.isArray(h.admission) && h.admission.every(g =>
      typeof g.path === "string" && (g.test === null || typeof g.test === "string")), "Missing admission rules");
    // Every concrete attempt satisfies this domain. An omitted validator
    // widens the search. A model is never evidence that the input works.
    const domain = and([h.domain, ...h.admission.map(g => g.test ?? "true")]);
    const node = { index, h, domain, edges: [] };
    nodes.push(node);
    const covered = new Set();
    for (const r of h.routes) {
      requireThat(states.has(r.to) && Array.isArray(r.evaluations), "Missing exit or evaluation inventory");
      let last = -1;
      const done = [];
      for (const i of r.evaluations) {
        requireThat(Number.isInteger(i) && last < i && i < h.sites.length, "Invalid evaluation index");
        last = i;
        const site = h.sites[i];
        covered.add(i);
        // Unknown safety leaves both success and failure possible.
        if (site.safe !== null) done.push(implies(site.when, site.safe));
      }
      const guard = and([domain, r.when, ...done]);
      const route = and([h.domain,r.when]);
      const edge = { node, h, r, route, guard, id: "edge" + edges.length };
      edges.push(edge);
      node.edges.push(edge);
    }
    for (const [i, site] of h.sites.entries()) {
      requireThat(covered.has(i), "Lost an evaluation on every exit");
      // Within a compound expression the scalar plan may list a record
      // validator before its members. Use the entry and evaluation guard
      // alone for safety.
      sites.push(point(node,site,i));
    }
  }
  requireThat(edges.length <= caps.paths && sites.length <= 2048, "Attempt graph budget exceeded");
  return { plan, nodes, edges, sites, states };
}

function point(node,site,index) {
  return { node,site,index,id:`eval/${node.index}/${index}`,
    at:and([node.domain,site.when]), source:and([node.h.domain,site.when]) };
}

// A view or migration can see arbitrary snapshots. It inherits neither a
// state invariant nor any delivery premise from a fresh machine.
export function snapshots(plan) {
  const nodes = plan.handlers.map((h,index)=>({ h,index,domain:h.domain }));
  const sites = nodes.flatMap(n=>n.h.sites.map((site,i)=>point(n,site,i)));
  requireThat(sites.length<=2048,"Evaluation check budget exceeded");
  return { graph:{ plan,nodes,sites }, states:new Map(), inputs:new Map(), header:plan.smt,
    enabled:new Map(nodes.map(n=>[n,"true"])) };
}

export function attempts(plan) {
  return { ...decisions(plan), world:world(plan), words:words(plan) };
}

// There is one update for each exit. Unprojected slots are unknown.
// Concrete observations use a fresh symbol, while a missing term in
// a candidate relation simply cannot establish the candidate.
export function bind(graph, inputs, decorate, fresh) {
  return graph.edges.map((edge,index) => {
    const { h, r, node } = edge;
    const pre = inputs.get(node), post = { ...r.updates };
    if (fresh) for (const [key,type] of Object.entries(fields(graph.states.get(r.to))))
      post[key] ??= fresh(type);
    for (const [key,value] of Object.entries(h.vars)) if (key.startsWith("start.")) post[key] = value;
    const extra = decorate(edge,pre,post,index);
    requireThat(typeof extra.guard === "string", "Missing transition condition");
    return { ...edge, pre, post, ...extra };
  });
}

// A proof over source paths intentionally permits extra deliveries and
// failed evaluations. Add observations to these copies, never edit a
// handler guard or a saved update on the checked program itself.
export function sourceSteps(plan) {
  const graph=decisions(plan);
  const inputs=new Map(graph.nodes.map(n=>[n,n.h.vars]));
  return bind(graph,inputs,({route},pre)=>({guard:route,pre:{...pre}}));
}

// A conditional field need only agree when every enclosing constructor
// is present. Register a Boolean predicate in the same candidate pool as
// scalar relations. Evaluate it afresh on both sides of each edge.
export function active(vars, field) {
  const tests = [];
  for (const part of field.matchAll(/\.(#Some|#Ok|#Err|#as_\w+)(?=\.|$)/g)) {
    const arm = part[1];
    const tag = arm === "#Some" ? "#isSome" : arm.startsWith("#as_") ? "#is_" + arm.slice(4) : "#isOk";
    const bit = vars[field.slice(0,part.index) + "." + tag];
    requireThat(bit, "Unrepresented tag of " + field);
    tests.push(arm === "#Err" ? not(bit) : bit);
  }
  return and(tests);
}

function hypotheses(plan, state, observer, input) {
  const values = [...new Set([0,1,...plan.constants.slice(0,16).flatMap(n => [n,n-1,n+1])])]
    .filter(Number.isSafeInteger);
  const guesses = relationCandidates(plan.context,state.shape,[],values);
  for (const [a,t] of Object.entries(fields(state))) {
    if (numeric(t)) {
      guesses.push({ a,op:"!=",b:0 });
      if (a.includes("#")) for (const b of values) for (const op of ["<=",">="])
        guesses.push({ name: `when present ${a} ${op} ${b}`,
          test: vars => implies(active(vars,a), holds(vars,{a,op,b})) });
    }
    if (tagSlot(a) && a.indexOf("#") === a.lastIndexOf("#"))
      for (const b of [true,false]) guesses.push({ a,op:"==",b });
  }
  return guesses.concat(observer.facts?.(state) ?? [],input.facts(state,values));
}

// A passive observer has typed registers, an initial value, a total update
// on each successful edge, and optional hypotheses. Missing program values
// become fresh unknowns. No register or question can disable an edge.
export function product(graph, observer = {}) {
  const { plan } = graph;
  let header = declarations + plan.smt + graph.words.definitions, next = 0;
  function fresh(type) {
    const name = "aux" + next++;
    header += `(declare-const ${name} ${sort(type)})\n`;
    return name;
  }
  const before = {}, initial = {}, registerTypes = {};
  const runtime = graph.world, input = delivery(graph);
  const system = {...runtime.registers,...input.registers};
  for (const k of Object.keys(observer.registers ?? {}))
    requireThat(!Object.hasOwn(system,k),"Observer overwrote a runtime register");
  for (const [k, reg] of Object.entries({ ...system,...observer.registers })) {
    requireThat(k.startsWith("@"), "Observer field collides with a program field");
    registerTypes[k] = reg.type;
    before[k] = fresh(reg.type);
    initial[k] = reg.initial ?? before[k];
  }
  const states = new Map(), derived = new Map();
  for (const s of plan.states) {
    const tests = new Map();
    const facts = hypotheses(plan,s,observer,input).concat(runtime.facts(s),graph.words.facts(s)).map(f => {
      if (!f.test) return f;
      const a = "?" + f.name;
      requireThat(!tests.has(a), "Duplicate predicate " + a);
      tests.set(a, f.test);
      return { a, op: "==", b: true };
    });
    derived.set(s.tag,tests);
    states.set(s.tag, { tag: s.tag, excluded: true, facts });
  }
  function extend(tag, vars) {
    for (const [name,test] of derived.get(tag) ?? []) vars[name] = test(vars);
    return vars;
  }
  const inputs = new Map(graph.nodes.map(n =>
    [n, extend(n.h.from, { ...n.h.vars, ...(n.h.from === null ? initial : before) })]));
  const admissions = new Map(graph.nodes.map(n=>[n,input.admission(n.h,inputs.get(n),fresh)]));
  const enabled = new Map(graph.nodes.map(n => {
    const pre = inputs.get(n);
    const live = runtime.enabled(n.h,pre);
    const accepted = admissions.get(n).test;
    return [n,accepted === "true" ? live : and([live,accepted])];
  }));
  const steps = bind(graph,inputs,(edge,pre,post) => {
    const { r } = edge;
    for (const k of Object.keys(before)) post[k] = pre[k];
    Object.assign(post, runtime.move(edge,pre),input.move(edge,pre,fresh,admissions.get(edge.node).index));
    const { updates = {}, observations = [] } = observer.move?.(edge, pre, fresh, Object.freeze({ ...post })) ?? {};
    for (const [k,value] of Object.entries(updates)) {
      requireThat(Object.hasOwn(observer.registers,k) && typeof value === "string", "Invalid observer update " + k);
      post[k] = value;
    }
    return { guard:and([enabled.get(edge.node),edge.guard]), post: extend(r.to,post), observations };
  },fresh);
  return { graph, header, delivery:input.inputs, shared:declarations, states, inputs, steps, enabled, before, registerTypes, registers: Object.keys(before) };
}

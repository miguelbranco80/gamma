// Lower the checked policy vocabulary to passive history registers.
// Neither a declared invariant nor an inferred field name is a premise.
import { and, or, numeric, tagSlot } from "../model/induction-logic.mjs";
import { countThresholds } from "../model/relations.mjs";
import { same } from "../model/load.mjs";
import { fields, implies, not } from "./graph.mjs";
import { increment, pending } from "./world.mjs";
import { committed } from "./questions.mjs";

export const sent = op => "@sent/" + op;
const bit = term => "@" + JSON.stringify(term);
const comparisons = new Map([["==","="],["!=","distinct"],["<","<"],["<=","<="],[">",">"],[">=",">="]]);
const binary = { and,or,implies:([x,y]) => implies(x,y) };
const atom = op => ["seen","since","flag"].includes(op);
const truth = b => b ? "true" : "false";

function* parts(t) {
  yield t;
  const pair = t[0] === "leads" || Object.hasOwn(binary,t[0]);
  if (t[0] === "not" || pair) yield* parts(t[1]);
  if (pair) yield* parts(t[2]);
}

export function translate(plan, state, vars, [op,a,b,c]) {
  const visit = t => translate(plan,state,vars,t);
  if (op === "not") {
    const term = visit(a);
    return term && not(term);
  }
  if (Object.hasOwn(binary,op)) {
    const x = visit(a), y = visit(b);
    return x && y && binary[op]([x,y]);
  }
  if (atom(op)) return vars[bit([op,a,b,c].filter(v=>v!==undefined))];
  if (op === "sent" && comparisons.has(b) && Number.isSafeInteger(c) && vars[sent(a)])
    return `(${comparisons.get(b)} ${vars[sent(a)]} ${c})`;
  if (op === "pending" && vars[pending(a)]) return "(> " + vars[pending(a)] + " 0)";
  if (op === "terminal") return truth(state.terminal);
  if (op === "linear" && plan.resources) {
    if (plan.resources.required.includes(state.tag)) return "true";
    const optional = plan.resources.optional;
    const slots = Object.hasOwn(optional,state.tag) ? optional[state.tag] : [];
    const live = slots.map(field=>vars["saved."+field+".#isSome"]);
    if (live.every(Boolean)) return or(live);
  }
  if (op === "state") return truth(state.tag === a);
  if (op === "holds") return state.tag !== a ? "false" : vars["saved."+b+".#isSome"];
  if (op === "view") {
    const rows = plan.viewConstants.filter(v => v.state === state.tag && [v.view,...v.to].join(".") === a);
    if (rows.length === 1) return truth(same(rows[0].value,b));
  }
}

function updateBit([op,event,b,c],h,old,fresh) {
  if (op === "since" && h.event === b) return "false";
  if (h.event !== event) return old;
  if (op !== "flag") return "true";
  const key = b === "<payload>" ? "input" : "input."+b;
  const value = fields(h)[key] === "Bool" ? h.vars[key] : fresh("Bool");
  return or([old,c ? value : not(value)]);
}

export function policy(graph,items) {
  const { plan } = graph;
  const claims = items.filter(x=>x.term);
  const terms = new Map(claims.flatMap(c=>[...parts(c.term)].map(t=>[bit(t),t])));
  const bits = [...terms].filter(([,t]) => atom(t[0]));
  const { remote } = graph.world;
  const counts = new Set(), registers = {};
  const thresholds = new Set(countThresholds(plan));
  for (const [op,name,,limit] of terms.values()) {
    if (!remote.has(name)) continue;
    if (op === "sent") {
      counts.add(name);
      if (Number.isSafeInteger(limit)) thresholds.add(limit);
    }
  }
  for (const [key] of bits) registers[key] = {type:"Bool",initial:"false"};
  for (const op of counts) registers[sent(op)] = {type:"Int",initial:"0"};

  function move({ h,r },pre,fresh) {
    const updates = {};
    for (const [key,t] of bits) updates[key] = updateBit(t,h,pre[key],fresh);
    for (const op of counts) updates[sent(op)] = increment(r,op,pre[sent(op)]);
    return { updates };
  }

  function facts(s) {
    const guesses = [];
    for (const op of counts) {
      const a = sent(op);
      guesses.push({a,op:">=",b:0});
      for (const b of thresholds) guesses.push({a,op:"<=",b});
      for (const [b,type] of Object.entries(s.shape)) if (numeric(type))
        for (const shift of [0,-1,1]) guesses.push({a,op:"==",b,shift});
    }
    // Learn truth or falsity of the owner's subformulas in each state.
    // Check both possibilities from scratch. Unsupported atoms can never
    // yield a surviving hypothesis.
    for (const [name,t] of terms) {
      if (["terminal","state","view","unsupported","leads"].includes(t[0])) continue;
      for (const positive of [true,false]) guesses.push({ name:(positive ? "" : "!")+name,
        test:vars => {
          const expr = translate(plan,s,vars,t);
          return expr ? (positive ? expr : not(expr)) : "false";
        } });
    }
    // A tag can correlate with an earlier event. These are the two
    // polarities of a Boolean implication, independent of field names.
    for (const a of Object.keys(s.slots).filter(k=>tagSlot(k) && k.indexOf("#") === k.lastIndexOf("#")))
      for (const [b] of bits) guesses.push({a,op:"or",b},{a,op:"implies",b});
    // Conditional intervals separate histories that merge in one state.
    // Literal thresholds only propose bounds. Every retained implication
    // is checked on all incoming paths, including first entry.
    for (const [field,t] of Object.entries(s.shape)) if (numeric(t))
      for (const [flag] of bits) for (const n of thresholds) if (n > 0)
        guesses.push({ name:`${flag} => ${field} >= ${n}`,
          test:vars=>implies(vars[flag],`(>= ${vars[field]} ${n})`) });
    return guesses;
  }
  function questions(model) {
    return claims.map(({kind,name,body,line,origin,term,spec}) => {
      const cases = model.steps.map(step =>
        committed(step, translate(plan,graph.states.get(step.r.to),step.post,term) ?? null));
      const unsupported = kind === "liveness" ? "Needs temporal verification" :
        !graph.world.exact && [...parts(term)].some(([op])=>op === "pending") ? "Only an upper bound on live calls" :
        cases.some(c=>c.good === null) ? "This observation is outside the supported policy fragment" : undefined;
      return { id:(origin ?? "program")+"/"+name, kind, label:name, body, line, origin, term, ...(spec && {spec:true}),
        quantifier:kind === "witness" ? "some" : "every", cases,unsupported };
    });
  }
  return { registers,move,facts,questions };
}

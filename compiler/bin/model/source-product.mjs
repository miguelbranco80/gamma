// Symbolic product for finding two different outcomes. Every step
// supplies the same caller data, clock and answer to both programs.
// Keep two separate stores of saved values, even after tag changes.
// Omitted terms can make a prefix infeasible. Only replay is evidence.
import { and, or } from "./induction-logic.mjs";
import { writers } from "./source-writers.mjs";
import { activePayload } from "./prerequisites.mjs";
import { requireThat } from "./load.mjs";

const old = term => term.replace(/\b([xt])(\d+)\b/g, (_, id, n) => id + "0" + n);
export { old as priorTerm };
const pair = (a,b) => a === null && b === null ? null : JSON.stringify([a,b]);
const eq = (a,b) => "(= " + a + " " + b + ")";
const neq = (a,b) => "(distinct " + a + " " + b + ")";
const saved = k => k === "saved" || k.startsWith("saved.");
const side = obj => Object.fromEntries(Object.entries(obj).filter(([k]) => saved(k))
  .map(([k,v]) => ["saved.#prior." + k, old(v)]));

// Integers representing strings have meaning only in their source file.
// Extend each list by all missing literals from the other, then translate
// the old numbers into the new ones. All remaining atoms map to themselves.
export function atoms(a,b,limit,namespace = old) {
  const strings = [...new Set([...b,...a])];
  requireThat(strings.length <= limit, "Too many distinct string literals for paired search");
  const ordinals = [...new Set([...a,...b])].map(s => strings.indexOf(s));
  function translate(term, type) {
    const x = namespace(term);
    if (type !== "String") return x;
    return ordinals.reduceRight((rest,j,i) =>
      i === j ? rest : "(ite " + eq(x,i) + " " + j + " " + rest + ")", x);
  }
  return { strings, translate };
}

function shared(a, b, translate, gaps) {
  const constraints = [old(a.domain), b.domain];
  for (const [key,x] of Object.entries(a.vars)) {
    if (saved(key)) continue;
    const type = a.shape[key] ?? a.slots?.[key];
    if (b.vars[key] && type && type === (b.shape[key] ?? b.slots?.[key])) constraints.push(eq(translate(x,type), b.vars[key]));
    else gaps.add("input shapes");
  }
  const h = {
    from: pair(a.from,b.from), event: b.event,
    domain: and(constraints), valid: and([old(a.valid), b.valid]),
    vars: { ...b.vars, ...side(a.vars) }, shape: b.shape, slots: b.slots, routes: [],
  };
  return h;
}

export function destinations(p) {
  return new Map(p.states.map(s => {
    const timers = p.timers.filter(t => t.state === s.tag).map(t => [t.event,t.delayMs]);
    return [s.tag, { ...s,alarms:JSON.stringify(timers) }];
  }));
}

export function difference(a, b, x, y, translate, gaps, {views=false,rename=old,includePrivate=true}={}) {
  // Only this search compares hidden slots, guarded by all enclosing
  // constructors below. Keep them out of unconditional scalar facts.
  const projected = s => ({ ...s.shape, ...s.slots });
  function fields(prev, next, shape, other) {
    const diffs = [];
    for (const [k,v] of Object.entries(prev)) {
      if (!Object.hasOwn(next,k) || !shape[k] || shape[k] !== other[k]) {
        gaps.add("unmatched fields");
        continue;
      }
      const differs = neq(translate(v,shape[k]), next[k]);
      if (k.includes("#")) {
        // Inactive payload variables are arbitrary on each side.
        // Ask separately about the tag and only compare live values.
        diffs.push(and([rename(activePayload(prev,[k],"true")),activePayload(next,[k],differs)]));
      } else diffs.push(differs);
    }
    return diffs;
  }
  // Run this as a separate search. A changed private score can be
  // invisible to every caller. A partial view projection should never
  // displace the original questions about state and issued work.
  if (views) {
    if (!a.views || !b.views) return;
    const visible = fields(a.views.fields,b.views.fields,a.views.shape,b.views.shape);
    if (visible.length) return { rank:0, test:or(visible) };
    return;
  }
  const effects = [];
  if (a.entered && b.entered && x.alarms !== y.alarms) effects.push("true");
  if (a.sends.length !== b.sends.length) effects.push("true");
  else for (const [i,p] of a.sends.entries()) {
    const q = b.sends[i];
    if (p.operation !== q.operation || p.kind !== q.kind) effects.push("true");
    else {
      const changes = fields(p.fields, q.fields, projected(p), projected(q));
      // The runner consumes these arguments outside the request body.
      // Target a different clock or timeout only when both commands run.
      for (const field of ["safeUntil","timeout"]) {
        const x = p[field], y = q[field];
        if (x === null || y === null) gaps.add("unknown request timing");
        else if (x === undefined || y === undefined) {
          if (x !== y) changes.push("true");
        } else changes.push(neq(rename(x),y));
      }
      effects.push(neq(rename(p.when),q.when));
      if (changes.length) effects.push(and([rename(p.when),q.when,or(changes)]));
    }
  }
  // Private state and route changes are only search hints. Two identical
  // views over different terminal tags need not be distinguishable.
  const terminal = x.terminal || y.terminal;
  const values = terminal || includePrivate ? fields(a.updates,b.updates,projected(x),projected(y)) : [];
  if (a.to !== b.to || a.entered !== b.entered || x.terminal !== y.terminal) values.push("true");
  if (!effects.length && !values.length) return;
  return { rank: effects.length ? 0 : terminal ? 1 : 2, test: or([...effects,...values]) };
}

export function product(a,b,explored,gaps,bounds,{views=false}={}) {
  const { strings, translate } = atoms(a.strings,b.strings,bounds.literals);
  const smt = b.smt + old(a.smt);
  const prev = destinations(a), next = destinations(b);
  const handlers = [], targets = [], timers = [];
  const work = new Map([[null, [null,null]]]);
  const left = Map.groupBy(a.handlers, h => h.from), right = Map.groupBy(b.handlers, h => h.from);
  let size = smt.length;
  outer: for (const [from,[l,r]] of work) {
    for (const t of b.timers) if (t.state === r) timers.push({ ...t, state: from });
    for (const p of left.get(l) ?? []) for (const q of right.get(r) ?? []) {
      if (p.event !== q.event) continue;
      const h = shared(p,q,translate,gaps);
      handlers.push(h);
      for (const u of p.routes) for (const v of q.routes) {
        if (explored.pairs >= bounds.pairs) { gaps.add("pairs"); break outer; }
        explored.pairs++;
        const when = and([old(u.when),v.when]), to = pair(u.to,v.to);
        const d = difference(u,v,prev.get(u.to),next.get(v.to),translate,gaps,{views});
        const updates = { ...v.updates,...side(u.updates) };
        size += when.length + h.domain.length + h.valid.length + (d?.test.length ?? 0) + JSON.stringify(updates).length;
        requireThat(size < bounds.bytes, "Source product too large");
        h.routes.push({ to, entered: v.entered, when, updates });
        work.set(to,[u.to,v.to]);
        if (d) targets.push({ h, goal: and([when,d.test]), rank: d.rank,
          target: { previous: { from:l, to:u.to, line:u.line }, current: { from:r, to:v.to, line:v.line }, event:q.event } });
      }
    }
  }
  explored.targets = targets.length;
  targets.sort((x,y) => x.rank - y.rank);
  const plan = { handlers, smt, strings, timers };
  writers(plan, targets.slice(0, bounds.goals));
  return { plan, targets };
}

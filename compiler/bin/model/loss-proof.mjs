// Mark one actual write. Remember arbitrary scalar projections of its
// payload until the corresponding missing reply and across all later
// handlers. A second write never overwrites the remembered values.
import { unique } from "./exchange-terms.mjs";
import { inductRelations } from "./induction.mjs";
import { and } from "./induction-logic.mjs";
import { requireThat, same, wireKey } from "./load.mjs";

const entries = Object.entries;
const wire = k => k.split(".").slice(1).map(wireKey).join(".");
const primitive = shape => entries(shape).filter(([k]) => !k.includes("#"));
const service = op => op.split(".")[0];
const distinct = xs => [...new Set(xs)];
const relevant = (w,s) => s.kind === "write" ? w === s.operation :
  s.kind === "read" && service(w) === service(s.operation);
const loss = (w,h) => ["::TimedOut","::UncertainCrash"].some(s => h.event === w + s);

// The scalar plan can omit a text join altogether. An independent
// all-sites expression suffices if it only uses immutable arguments
// or a handled input that cannot occur twice, even around a loop.
function expressions(plan) {
  const all = Map.groupBy(plan.exchangeTerms.all, f => f.name), once = new Map();
  function known(t) {
    if (!Array.isArray(t)) return false;
    if (["arg","lit","int","bool"].includes(t[0])) return true;
    if (t[0] === "input") {
      if (!once.has(t[1])) once.set(t[1],unique(plan.handlers,t[1]));
      return once.get(t[1]);
    }
    return t.length === 3 && ["+","-","*","/"].includes(t[0]) && known(t[1]) && known(t[2]);
  }
  return (sites,k) => {
    const rows = all.get(sites[0].operation + "." + wire(k));
    if (rows?.length === 1 && known(rows[0].term) && sites.every(s => rows[0].lines.includes(s.line))) return rows[0].term;
  };
}

// A later poll can use a different key from the immediate lookup. All
// sends in the group under comparison must copy the exact same immutable
// argument. Both loss handlers and alternative routes count too.
function readArgument(plan,sites,field) {
  if (sites[0].kind !== "read") return;
  const name = Object.keys(plan.context).find(k => sites.every(s =>
    typeof s.vars[k] === "string" && s.fields[field] === s.vars[k]));
  if (name) return ["arg",...name.split(".").slice(1).map(wireKey)];
}

function analyze(model, plan, write, sites, moves, index, boundedByReply = false) {
  const label = write + (boundedByReply ? "/untilLocalReply" : "");
  const source = primitive(sites[0].shape);
  const tags = new Map(plan.states.map(s => [s.tag, {...s.shape, ...plan.context}]));
  const live = new Set(sites.map(s => s.into));
  const marked = new Map(source.map(([k],i) => [k, "lost" + index + (boundedByReply ? "r_" : "_") + i]));
  const fields = source.map(([k,type]) => ({ name:wire(k), type }));
  const first = k => "original." + wire(k);
  const memory = pick => Object.fromEntries(source.map(([k]) => [first(k), pick(k)]));
  const remembered = memory(k => marked.get(k));
  const start = h => Object.fromEntries(Object.keys(plan.context).map(k => [k,h.vars[k]]));
  const pending = tag => label + "/live/" + tag;
  const later = tag => label + "/after/" + tag;
  const targets = new Map(), reached = new Set();
  const steps = [];
  function step({h,r}, from, to, s, observe = false) {
    const pre = from ? {...h.vars,...remembered} : h.vars;
    if (from) requireThat(Object.keys(tags.get(h.from)).every(k => Object.hasOwn(h.vars,k)),
      "Incomplete scalar state in loss comparison");
    const post = observe ? {...remembered, ...s.fields} :
      {...start(h), ...r.updates, ...(from ? remembered : memory(k => s.fields[k]))};
    // In this separate scope, stop before the first later decision
    // containing ANY local reply, including other sends in that decision.
    const within = from && boundedByReply ? r.localReplies.map(g => "(not " + g + ")") : [];
    steps.push({ h:{from,event:h.event,vars:pre}, r:{to,line:s?.line ?? r.line}, pre, post,
      guard:and([h.domain,r.when,s?.when ?? "true",...within]) });
  }
  function follow(move, direct) {
    const { h, r } = move, from = direct ? pending(h.from) : later(h.from);
    reached.add(r.to);
    step(move, from, later(r.to));
    for (const s of r.sends) if (relevant(write,s)) {
      const tag = label + (direct ? "/during/" : "/later/") + s.operation;
      if (!targets.has(tag)) targets.set(tag,{direct,sends:[]});
      targets.get(tag).sends.push({...s,vars:h.vars});
      step(move, from, tag, s, true);
    }
  }
  // SQLite retires all earlier attempts on entry. A stay may preserve
  // the selected one, even if another reply of its kind is handled.
  // Count every stay. Deferred replies cannot be replayed by the store.
  for (const move of moves) {
    const {h,r} = move;
    for (const s of r.sends) if (s.operation === write) step(move,null,pending(r.to),s);
    if (!live.has(h.from)) continue;
    if (!r.entered) step(move,pending(h.from),pending(r.to));
    if (loss(write,h)) follow(move,true);
  }
  for (const tag of reached) for (const move of moves) if (move.h.from === tag) follow(move,false);
  if (!targets.size) return [];
  const needed = new Set(targets.keys());
  for (const tag of needed) for (const {h,r} of steps) if (h.from && r.to === tag) needed.add(h.from);
  for (const [k,type] of source)
    model.header += "; " + write + "." + wire(k) + "\n(declare-const " + marked.get(k) + " " +
      (type === "Bool" ? "Bool" : "Int") + ")\n";
  for (const edge of steps) if (needed.has(edge.r.to))
    model.steps.push({...edge,id:"lossStep"+model.steps.length});

  const rows = [];
  const terms = new Map(source.map(([k]) => [k,model.expression(sites,k)]));
  for (const tag of needed) {
    const target = targets.get(tag), s = target?.sends[0];
    const coordinates = primitive(s?.shape ?? tags.get(tag.split("/").at(-1)));
    const facts = coordinates.flatMap(([b,type]) => source.filter(([k,t]) =>
      type === t && (s?.kind !== "write" || k === b)).map(([k]) => ({a:first(k),op:"==",b})));
    requireThat((model.candidates += facts.length) <= 8000, "Too many fields after loss");
    const state = {tag, excluded:true, facts};
    model.states.set(tag,state);
    if (!target) continue;
    const row = {write,operation:s.operation,kind:s.kind,direct:target.direct,original:fields,
      writeLines:distinct(sites.map(i => i.line)),lines:distinct(target.sends.map(i => i.line))};
    rows.push(() => {
      row.fields = coordinates.map(([b,type]) => {
        const all = model.expression(target.sends,b), equal = [];
        const term = all ?? readArgument(plan,target.sends,b);
        for (const [k,t] of source) {
          if (type !== t || (s.kind === "write" && k !== b)) continue;
          if (state.facts.some(f => f.a === first(k) && f.b === b)) equal.push({from:wire(k),via:"induction"});
          else if (term && same(term,terms.get(k))) {
            equal.push({from:wire(k),via:"stable-expression",term});
            if (!all) model.groupedReads = true;
          }
        }
        return {name:wire(b),type,equal};
      });
      return row;
    });
  }
  return rows;
}

export function proveLoss(plan,out) {
  const moves = plan.handlers.flatMap(h => h.routes.map(r => ({h,r})));
  const sends = moves.flatMap(({r}) => r.sends.map(s => ({...s,into:r.to})));
  const writes = Map.groupBy(sends.filter(s => s.kind === "write"), s => s.operation);
  requireThat(writes.size <= 12 && moves.length <= 1024 && sends.length <= 384, "Too many routes after loss");
  requireThat(moves.every(({h,r}) => r.entered || h.from === r.to), "A stay changed state");
  for (const sites of Map.groupBy(sends,s => s.operation).values())
    requireThat(sites.every(s => s.kind === sites[0].kind && same(s.shape,sites[0].shape)), "Inconsistent request shape");
  const model = {header:plan.smt,steps:[],states:new Map(),rules:[],operations:[],expression:expressions(plan),candidates:0};
  const hasReplies = moves.some(({r}) => r.localReplies?.length);
  const results = [...writes].flatMap(([w,sites],i) => {
    const all = analyze(model,plan,w,sites,moves,i);
    const bounded = hasReplies ? analyze(model,plan,w,sites,moves,i,true) : [];
    return all.map((make,j) => () => {
      const row = make(), until = bounded[j]?.();
      if (until) for (const [n,f] of row.fields.entries()) {
        const extra = until.fields[n].equal.filter(e => !f.equal.some(a => a.from === e.from));
        if (extra.length) f.beforeReply = extra;
      }
      return row;
    });
  });
  if (!results.length) return;
  const cert = inductRelations(model,out,"after-loss.smt2");
  const rows = results.map(make => make());
  const scope = model.groupedReads ? "all write sites and all read sites in the indicated group (loss handler or later)" : "all send sites";
  return {status:"analyzed",digest:plan.digest,...cert,rows,
    scope:"Remember any one write in a fresh instance until its TimedOut or UncertainCrash handler. Compare new requests there and after any number of further successful decisions.",
    limits:[
      "Assumes SQLite attempt retirement, no upgrade and no deferred remote replies. Compares the same write route or reads on the same declared service.",
      ...(hasReplies ? ["beforeReply stops before the first subsequent decision issuing a local reply. Includes no sends by that decision."] : []),
      "The SMT certificate covers induction. Stable expressions use " + scope + " and exclude repeated input origins separately.",
      "Only listed scalar projections. No claim that an occurrence is reachable, delivered, or a retry. Equal values need not be the recipient's key.",
    ]};
}

// Infer when a write cannot be issued after a particular handler.
// The graph proposes an invariant. A second pass checks initiation,
// preservation and write exclusion against every source route in Z3.
import { isolated as test } from "../core/solver.mjs";
import { increment,requestLifecycle,retainedCount } from "../core/world.mjs";
import { sourceSteps,not } from "../core/graph.mjs";
import { inductiveStep } from "../core/preservation.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const limits = { bits: 3, counts: 16, questions: 2048, nodes: 4096, moves: 65536 };
const eq = (x,y) => "(= " + x + " " + y + ")";
const key = x => JSON.stringify(x);

// Restrict the abstraction to total Boolean fields and outer tags.
// Omitted positions range over both values on every step. Only count
// remote operations whose replies can never enter the deferred inbox.
function dimensions(plan,machine) {
  const bits = new Map([[null,[]]]);
  for (const { tag,shape,slots } of plan.states) {
    const fields = Object.entries({ ...shape,...slots }).filter(([k,t]) =>
      t === "Bool" && (!k.includes("#") || /^[^#]+\.#is(Some|Ok)$/.test(k))).map(([k]) => k);
    bits.set(tag,fields.slice(0,limits.bits));
  }
  const remote = e => machine.inputs.replies.has(e) && e !== machine.local?.reply;
  const op = e => e.split("::")[0];
  const omit = new Set(Object.values(machine.source.states).flatMap(s => s.defer.filter(remote).map(op)));
  const {retiring,replies}=requestLifecycle(plan);
  const immediate=new Set(replies.values());
  const ops = [...new Set(plan.handlers.flatMap(h => h.routes.flatMap(r => r.sends
    .filter(s => s.kind !== "local" && immediate.has(s.operation) && !omit.has(s.operation)).map(s => s.operation))))].slice(0,limits.counts);
  const consume = h => remote(h.event) ? ops.indexOf(retiring(h)) : -1;
  return { bits, ops, consume };
}

const maskIs = (fields,mask,read) => and(fields.map((k,i) => mask & (1<<i) ? read(k) : "(not " + read(k) + ")"));

// Supersets suffice for discovery. A missing assignment here is a
// wildcard. In the independent proof it is a fresh unconstrained Bool.
function possible(plan,steps,{bits},bounds) {
  const tests = [], edges = [];
  const ask = term => {
    requireThat(tests.length < limits.questions, "Too many guard combinations");
    return tests.push(test(term))-1;
  };
  const match = (fields,mask,vars) => and(fields.flatMap((k,i) => !vars[k] ? [] :
    [mask & (1<<i) ? vars[k] : "(not " + vars[k] + ")"]));
  for (const {h,r,guard,post} of steps) {
    const a = bits.get(h.from), b = bits.get(r.to);
    for (let i=0; i < (1<<a.length); i++) for (let j=0; j < (1<<b.length); j++) {
      const term = and([guard,match(a,i,h.vars),match(b,j,post)]);
      const check = ask(term);
      edges.push({h,r,i,j,check,issues:r.sends.map(s => s.when === "true" ? check : ask(and([term,s.when])))});
    }
  }
  const answer = solve(plan.smt + tests.join(""),bounds).split("\n");
  requireThat(answer.length === tests.length && answer.every(x => ["sat","unknown","unsat"].includes(x)),
    "Incomplete guard checks");
  return edges.filter(e => answer[e.check] !== "unsat").map(e =>
    ({...e,sends:e.r.sends.filter((_,i) => answer[e.issues[i]] !== "unsat")}));
}

// 0 / at most 1 / arbitrary. A stay retains any live sibling. On entry
// even a self-transition cancels previous attempts. Ignore explicit
// cancellations, ignored inputs, alarm order and caller restrictions.
function discover(edges, anchors, {ops,consume}) {
  const outgoing = Map.groupBy(edges,e => key([e.h.from,e.i]));
  const known = new Map(), todo = [], issued = new Map(), direct = new Map();
  function visit(tag,mask,counts,seen) {
    const id = key([tag,mask,counts]);
    const old = known.get(id);
    if (old && [...seen].every(x => old.seen.has(x))) return old.links;
    // Retain the outgoing edges for replay. Growing the marker set never
    // changes which moves a cell allows. The proof ignores these links.
    const links = old?.links ?? new Map();
    const cell = {tag,mask,counts,links,seen:new Set([...(old?.seen ?? []),...seen])};
    known.set(id,cell);
    requireThat(known.size <= limits.nodes && todo.length < limits.moves, "Pending call graph budget");
    todo.push(cell);
    return links;
  }
  const graph = visit(null,0,ops.map(() => 0),[]);
  let moves = 0;
  for (const cell of todo) for (const edge of outgoing.get(key([cell.tag,cell.mask])) ?? []) {
    const {h,r,j,sends} = edge;
    requireThat(++moves <= limits.moves, "Pending call move budget");
    const retire = consume(h);
    if (cell.counts[retire] === 0) continue;
    const seen = new Set(cell.seen);
    if (anchors.has(h)) {
      seen.add(anchors.get(h));
      if (!direct.has(h)) direct.set(h,new Set());
      for (const s of sends) if (s.kind === "write") direct.get(h).add(s.operation);
    }
    for (const a of seen) {
      if (!issued.has(a)) issued.set(a,new Set());
      for (const s of sends) if (s.kind === "write") issued.get(a).add(s.operation);
    }
    const next = cell.counts.map((n,i) => {
      const keep = r.entered ? 0 : (i === retire && n === 1) ? 0 : n;
      return Math.min(2,keep + sends.filter(s => s.kind !== "local" && s.operation === ops[i]).length);
    });
    cell.links.set(edge,visit(r.to,j,next,seen));
  }
  return { cells: [...known.values()], issued, direct, moves, graph };
}

// For any number of successful decisions, a marker can remain zero
// or nondeterministically remember one handled occurrence forever.
// Use actual nonnegative counts, not the discovery graph's saturation
// rule. The invariant is downward closed under further retirement.
function check(plan,steps,anchors,{bits,ops,consume},cells,excluded,immediate,single,bounds) {
  let script = plan.smt;
  const define = (name,sort) => {
    script += "(declare-const " + name + " " + sort + ")\n";
    return name;
  };
  const prior = define("marked","Int"), after = define("nextMark","Int");
  const pending = ops.map((_,i) => define("pending"+i,"Int"));
  const reads = Array.from({length:limits.bits},(_,i) => define("unknownPre"+i,"Bool"));
  const writes = reads.map((_,i) => define("unknownPost"+i,"Bool"));
  const byTag = Map.groupBy(cells,c => c.tag);
  function invariant(tag,vars,counts,selector,fresh) {
    const fields = bits.get(tag);
    return or((byTag.get(tag) ?? []).map(c => and([
      maskIs(fields,c.mask,k => vars[k] ?? fresh[fields.indexOf(k)]),
      or([0,...c.seen].map(i => eq(selector,i))),
      ...counts.map((n,i) => c.counts[i] === 2 ? "(<= 0 " + n + ")" : "(<= 0 " + n + " " + c.counts[i] + ")"),
    ])));
  }
  const starts = steps.filter(s=>s.h.from===null).map(s=>s.guard);
  script += test(or(starts));
  const expected = ["sat"];
  for (const {h,r,guard,post:values} of steps) {
    const init = h.from === null, retire = consume(h);
    const old = init ? eq(prior,0) : invariant(h.from,h.vars,pending,prior,reads);
    const mark = or([eq(after,prior), ...(!anchors.has(h) ? [] : [and([eq(prior,0),eq(after,anchors.get(h))])])]);
    const next = pending.map((n,i)=>increment(r,ops[i],
      retainedCount(r,init?"0":n,Number(i===retire))));
    const post = invariant(r.to,values,next,after,writes);
    const violations = r.sends.filter(s => s.kind === "write").flatMap(s =>
      excluded.filter(x => x.operation === s.operation).map(x => and([eq(after,x.marker),s.when])));
    // This handler may enable a later write. Only exclude sends made
    // by this decision itself, on every route from the invariant.
    for (const x of immediate) if (x.marker === anchors.get(h)) {
      const sites = r.sends.filter(s => s.kind === "write" && s.operation === x.operation);
      if (!sites.length) continue;
      script += "; no " + x.operation + " during " + x.event + " in " + x.receivedIn + "\n";
      (x.queries ??= []).push(expected.length);
      violations.push(...sites.map(s => s.when));
    }
    script += "; " + (init ? "start" : "handler") + " at " + h.line + " -> " + r.line + "\n";
    const enabled=and([guard,mark,...(retire < 0 ? [] : ["(> " + pending[retire] + " 0)"])]);
    const {at,good}=inductiveStep(old,enabled,post,violations.map(not));
    script += test(and([at,not(good)]));
    requireThat(script.length <= bounds.bytes, "Pending call proof budget");
    expected.push("unsat");
  }
  // A separate consequence of the closed invariant. This concerns
  // every live attempt (Pending or Dispatched), before any given
  // reply has retired its own attempt. Its tag may be arbitrary.
  for (const q of single) {
    const index = ops.indexOf(q.operation);
    const inv = invariant(q.state,{},pending,prior,reads);
    script += "; live limit for " + q.operation + " in " + q.state + "\n";
    q.query = expected.length;
    script += test(and([inv,"(> " + pending[index] + " 1)"]));
    requireThat(script.length <= bounds.bytes, "Pending call proof budget");
    expected.push("unsat");
  }
  const actual = solve(script,bounds).split("\n");
  requireThat(key(expected) === key(actual), "Could not establish the proposed write exclusions");
  return {script,proof:{digest:hash(script),expected}};
}

export function afterInput(plan,machine,groups,bounds) {
  const rows = groups.filter(g => g.row.scope !== "same-decision");
  const self = groups.filter(({h,row}) => row.source === "reply" && row.request === row.operation &&
    h.routes.some(r => !r.entered));
  if (!self.length && !groups.some(g => !g.row.example && !g.row.pairs)) return;
  const summary = { status:"open", limits,
    scope:"New writes queued during or after this handler on one fresh instance, with ordinary SQLite retirement. The single-operation limit counts Pending and Dispatched attempts together before retirement. No upgrade, delivery or intent claim." };
  try {
    const dims = dimensions(plan,machine);
    const anchors = new Map([...new Set(rows.map(g => g.h))].map((h,i) => [h,i+1]));
    const steps = sourceSteps(plan);
    const edges = possible(plan,steps,dims,bounds);
    const {cells,issued,direct,moves,graph} = discover(edges,anchors,dims);
    const describe = g => ({marker:anchors.get(g.h),event:g.h.event,receivedIn:g.h.from,operation:g.row.operation});
    const excluded = rows.filter(g => {
      const may = issued.get(anchors.get(g.h));
      return may && !may.has(g.row.operation);
    }).map(describe);
    const matches = (x,h,row) => anchors.get(h) === x.marker && x.operation === row.operation;
    const immediate = groups.filter(({h,row}) => row.scope === "same-decision" &&
      direct.has(h) && !direct.get(h).has(row.operation) && !excluded.some(x => matches(x,h,row))).map(describe);
    Object.assign(summary,{ cells:cells.length, moves, operations:dims.ops, bits:Object.fromEntries(dims.bits) });
    // A handled reply retires one actual attempt on its exact route.
    // Omit deferred answers and operations outside the count budget.
    const single = [];
    for (const {h,row} of self) {
      const i = dims.consume(h), state = h.from, operation = row.operation;
      if (i < 0 || dims.ops[i] !== operation || single.some(q => q.state === state && q.operation === operation)) continue;
      const counts = cells.filter(c => c.tag === state).map(c => c.counts[i]);
      if (counts.includes(1) && counts.every(n => n <= 1)) single.push({state,operation,maxLive:1});
    }
    if (!excluded.length && !immediate.length && !single.length) return {summary,graph};
    const {script,proof} = check(plan,steps,anchors,dims,cells,excluded,immediate,single,bounds);
    if (immediate.length) summary.scope += " An immediate exclusion applies only to the selected decision.";
    let disagreement = false;
    for (const {h,row} of groups) {
      const narrow = row.scope === "same-decision" && immediate.some(x => matches(x,h,row));
      if (!narrow && !excluded.some(x => matches(x,h,row))) continue;
      const conflict = !!(row.example || row.pairs);
      disagreement ||= conflict;
      row.reachability = conflict ? "disagreement" : "excluded";
      if (!conflict) {
        row.reason = narrow ? "This decision cannot queue a new write to this operation" :
          "No new write to this operation can follow the handled input";
        row.fields = [];
      }
    }
    const retireOnly = new Set(disagreement ? [] : self.filter(({h,row}) => single.some(q =>
      q.operation === row.operation && q.state === h.from && dims.ops[dims.consume(h)] === q.operation)));
    return {script,graph,retireOnly,summary:{...summary,proof,excluded,...(immediate.length && {immediate}),
      single,status:disagreement ? "disagreement" : "proved"}};
  } catch (e) {
    return {summary:{...summary,error:e.message.slice(0,240)}};
  }
}

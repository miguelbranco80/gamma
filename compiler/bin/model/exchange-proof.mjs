// Functional dependence, with both runs allowed to take different paths.
// These are implications between payloads when both writes happen. No
// assumption that receiving an answer authorizes anything, that either
// write must occur, or that an earlier answer was the reason for a write.
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat, wireKey } from "./load.mjs";
import { coordinates } from "./record-flow.mjs";
import { rename, solve } from "./source-prefix.mjs";

const input = k => !k.includes("#") && (k === "input" || k.startsWith("input."));
const isEnd = tag => ["Expired", "TimedOut", "UncertainCrash"].includes(tag);
const entries = Object.entries;
const equal = (x,y) => "(= " + x + " " + y + ")";

// Follow one selected handled occurrence, including every later handler,
// retry and loop. A second answer with the same kind does not replace it.
// At joins keep a saved field only if every route copies the very same
// selected scalar. Missing or computed updates lose the equality. Ignored
// and deferred arrivals that do not run a handler leave the relation alone.
function suffix(plan, anchor, sites, preserved) {
  const reached = new Map(), work = [];
  function follow(h, aliases) {
    const sources = new Map(entries(aliases).map(([k,name]) => [h.vars[k], name]));
    for (const k of Object.keys(plan.context)) if (h.vars[k]) sources.set(h.vars[k], k);
    for (const r of h.routes) {
      const copies = Object.fromEntries(entries(r.updates).filter(([k,x]) => !k.includes("#") && sources.has(x))
        .map(([k,x]) => [k, sources.get(x)]));
      const old = reached.get(r.to);
      const keep = old ? Object.fromEntries(entries(old).filter(([k,v]) => copies[k] === v)) : copies;
      if (old && entries(old).length === entries(keep).length) continue;
      reached.set(r.to, keep);
      work.push(r.to);
    }
  }
  const captured = Object.fromEntries(Object.keys(anchor.shape).filter(k => input(k) || Object.hasOwn(preserved,k))
    .map(k => [k,k]));
  follow(anchor, captured);
  for (const state of work) {
    for (const h of plan.handlers) if (h.from === state) follow(h, reached.get(state));
  }
  return sites.filter(x => x.s.kind === "write").flatMap(site => {
    const out = [];
    if (site.h === anchor) out.push({ ...site, direct: true, aliases: captured });
    if (reached.has(site.h.from)) out.push({ ...site, direct: false, aliases: reached.get(site.h.from) });
    return out;
  });
}

// In the fresh SQLite runner a reply must retire a live attempt. Entry
// cancels both pending and dispatched rows. A stay may leave any previous
// request live, so include stays as well as entries, including those from
// replay. Replies cannot pass deferred-inbox validation. If the matching
// state cannot be established, take all sends of that operation.
export function exchangeGroups(plan, { machine, key, layout }, bounds, gaps) {
  const sites = plan.handlers.flatMap(h => h.routes.flatMap(r => r.sends.map(s => ({ h, r, s }))));
  if (!sites.some(x => x.s.kind === "write")) return [];
  requireThat(plan.handlers.length <= bounds.handlers && sites.length <= bounds.sites, "Too many exchange sites");
  const groups = [];
  const stable = plan.handlers.every(h => h.routes.every(r => r.entered || r.to === h.from));
  for (const h of plan.handlers) {
    if (!h.event) continue;
    requireThat(plan.handlers.filter(x => x.event === h.event && x.from === h.from).length === 1,
      "Ambiguous exchange handler");
    const [operation, tag] = h.event.split("::");
    const remote = machine.inputs.replies.has(h.event) && !isEnd(tag) && h.event !== machine.local?.reply;
    if (!remote && !(machine.inputs.events.has(h.event) && Object.keys(h.shape).some(input))) continue;
    const narrow = remote && stable && Object.values(machine.source.states).every(s => !s.defer?.includes(h.event));
    const issued = remote ? sites.filter(x => x.s.operation === operation &&
      ["read","write"].includes(x.s.kind) && (!narrow || x.r.to === h.from)) : [];
    // A selected request can survive arbitrarily many stays. Relate
    // the state saved at issue to the state at reply only for coordinates
    // preserved verbatim by *every* stay. Entry cancels that attempt.
    const here = plan.handlers.filter(x => x.from === h.from);
    const preserved = narrow ? Object.fromEntries(entries(h.shape).filter(([k]) =>
      (k === "saved" || k.startsWith("saved.")) && here.every(x =>
        x.routes.every(r => r.entered || (x.vars[k] && x.vars[k] === r.updates[k]))))) : {};
    const sends = suffix(plan, h, sites, preserved);
    for (const [op, targets] of Map.groupBy(sends, x => x.s.operation)) {
      const shape = Object.assign({}, ...targets.map(x => x.s.shape));
      if (Object.keys(shape).length > bounds.fields) gaps.add("fields");
      const fields = Object.keys(shape).filter(k => !k.includes("#")).slice(0, bounds.fields);
      const row = { event: h.event, receivedIn: h.from, operation: op, source: remote ? "reply" : "caller",
        ...(remote && { request: operation, issueSites: issued.length, issuedInto: narrow ? h.from : null }),
        direct: targets.some(x => x.direct), later: targets.some(x => !x.direct), fields: [] };
      if (remote && !issued.length) row.reason = "No matching issuing transition";
      else if (!fields.length) row.reason = "No scalar write fields";
      const keys = Object.keys(plan.context).filter(k => k.split(".").length === 2 && wireKey(k.slice(6)) === key);
      const keyField = keys.length === 1 ? keys[0] : undefined;
      if (keyField) row.key = keyField;
      groups.push({ row, h, targets, issued, shape, fields, keyField, preserved });
    }
  }
  // Spend the first replay budget on direct questions before long prefixes.
  if (groups.length > bounds.groups) gaps.add("groups");
  const selected = groups.sort((a,b) => Number(b.row.direct) - Number(a.row.direct) ||
    Number(a.row.source === "reply") - Number(b.row.source === "reply")).slice(0, bounds.groups);
  for (const g of selected) g.records = coordinates(layout,g);
  return selected;
}

// Independent copies of the request-issuing and writing decisions. Only
// immutable starts agree *within* one run. Across runs only observed request
// fields and the selected input are shared. An unsupported term leaves its
// observation free, never a reason to rule out a path. Even the saved
// states, other inputs, and the clocks may differ between the two copies.
function formula(plan, g, context) {
  let fresh = 0, declarations = "";
  function names(shape) {
    return Object.fromEntries(entries(shape).map(([k,type]) => {
      const v = "v" + fresh++;
      declarations += "(declare-const " + v + " " + (type === "Bool" ? "Bool" : "Int") + ")\n";
      return [k,v];
    }));
  }
  const request = names(Object.assign({}, ...g.issued.map(x => x.s.shape)));
  const answer = names(Object.fromEntries(entries(g.h.shape).filter(([k]) => input(k))));
  function side(i) {
    const start = names(plan.context), write = names(g.shape), saved = names(g.preserved);
    const source = { ...answer, ...start, ...saved };
    function choose(sites, j, observed) {
      return or(sites.map(({ h, r, s, aliases = {} }) => {
        const terms = [h.domain, r.when, s.when];
        const bind = (v, term) => { if (v && term !== undefined) terms.push(equal(v, term)); };
        for (const [key,v] of entries(start)) bind(v, h.vars[key]);
        for (const [key,v] of entries(observed)) bind(v, s.fields[key]);
        if (observed === request) for (const [key,v] of entries(saved)) bind(v, r.updates[key]);
        for (const [key,name] of entries(aliases)) bind(source[name], h.vars[key]);
        return rename(and(terms), j);
      }));
    }
    const issued = g.row.source === "reply" ? choose(g.issued, i, request) : "true";
    return { start, write, allowed: and([issued, choose(g.targets, i + 1, write)]) };
  }
  const left = side(0), right = side(2);
  let body = "(push 1)\n" + declarations + "(assert " + left.allowed + ")\n";
  // Compare to the actual triggering request in this run. Do this
  // before sharing any values with a second run or assuming a fixed key.
  for (const c of g.records)
    body += "(push 1)\n(assert (distinct " + request[c.request] + " " + left.write[c.write] + "))\n(check-sat)\n(pop 1)\n";
  body += "(assert " + right.allowed + ")\n(check-sat)\n";
  // Successively hold fixed more context. Both runs may still observe
  // different routes, other replies and times, even at identical starts.
  g.row.checks = ["exchange", ...(g.keyField ? ["sameKey"] : []), "sameStart"];
  body += "(push 1)\n";
  for (const mode of g.row.checks) {
    const keys = mode === "sameKey" ? [g.keyField] : mode === "sameStart" ? Object.keys(plan.context) : [];
    for (const key of keys) body += "(assert " + equal(left.start[key],right.start[key]) + ")\n";
    for (const k of g.fields)
      body += "(push 1)\n(assert (distinct " + left.write[k] + " " + right.write[k] + "))\n(check-sat)\n(pop 1)\n";
  }
  body += "(pop 1)\n";
  // No common key or start is assumed here. A comparison that selected
  // this write can itself establish equality of a starting argument.
  for (const key of context)
    body += "(push 1)\n(assert (distinct " + left.start[key] + " " + right.start[key] + "))\n(check-sat)\n(pop 1)\n";
  return body + "(pop 1)\n";
}

// Text values are integer names. Give the solver only equations true
// of concatenation, without constraining the rest of its string model.
// If either component is known it can be removed. If neither is known,
// two different pairs can still denote the same text. TextAssembly.lean
// checks both removals and exhibits just such a collision.
function joins(terms) {
  if (!terms.length) return "";
  let body = "(declare-fun joinText (Int Int) Int)\n" +
    "(declare-fun beforeSuffix (Int Int) Int)\n(declare-fun afterPrefix (Int Int) Int)\n";
  for (const [result,a,b] of terms)
    for (let i = 0; i < 4; i++) {
      body += rename("(assert (= " + result + " (joinText " + a + " " + b + ")))\n" +
        "(assert (= " + a + " (beforeSuffix " + result + " " + b + ")))\n" +
        "(assert (= " + b + " (afterPrefix " + result + " " + a + ")))\n", i);
    }
  return body;
}

export function proveExchanges(plan, groups, bounds) {
  const jobs = groups.filter(g => !g.row.reason);
  if (!jobs.length) return;
  requireThat(plan.smt.length * 4 <= bounds.bytes, "Exchange header too large");
  let script = [0,1,2,3].map(i => rename(plan.smt,i)).join("");
  const words = plan.joins ?? [];
  script += joins(words);
  const context = words.length ? entries(plan.context).filter(([k,t]) =>
    t === "String" && !k.includes("#")).map(([k]) => k).slice(0,bounds.fields) : [];
  let count = 0;
  for (const g of jobs) {
    if (g.records.length) g.row.recordCheck = count;
    count += g.records.length;
    g.row.check = count;
    script += formula(plan, g, context);
    count += 1 + g.row.checks.length * g.fields.length;
    if (context.length) {
      g.row.startChecks = { query: count, fields: context, equal: [] };
      count += context.length;
    }
    requireThat(script.length <= bounds.bytes, "Exchange queries too large");
  }
  const answers = solve(script, bounds).split("\n");
  requireThat(answers.length === count && answers.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete exchange checks");
  for (const g of jobs) {
    const i = g.row.check;
    if (answers[i] !== "sat") g.row.reason = "No satisfiable base relation";
    g.kept = new Set(g.records.filter((_,j) => !g.row.reason &&
      answers[g.row.recordCheck + j] === "unsat").map(c => c.write));
    g.proved = new Map();
    const starts = g.row.startChecks;
    if (starts && !g.row.reason)
      starts.equal = starts.fields.filter((_,j) => answers[starts.query+j] === "unsat");
    if (!g.row.reason) for (const [j,k] of g.fields.entries()) {
      const mode = g.row.checks.find((_,m) => answers[i + 1 + m*g.fields.length + j] === "unsat");
      if (mode) g.proved.set(k,mode);
    }
  }
  return { script, proof: { digest: hash(script), expected: answers } };
}

// Independent of the scalar SMT relation. Follow exact terms from *all*
// send sites in the same lowered program. Equal inputs suffice for equal
// results on successful writes. An argument can also be recovered from
// the selected request, even when it occurs inside text.
import { singleArgument } from "./text-assemblies.mjs";
import { normal } from "./outcome-concat.mjs";
import { wireKey } from "./load.mjs";

// After any handler for this event, overapproximate every future state.
// Include stays, re-entries and handlers invoked by deferred replay. If
// any handler for the event is reachable again, a path rooted at its
// name might denote an earlier or later occurrence.
export function unique(handlers, event) {
  const seen = new Set();
  const follow = h => { for (const r of h.routes) seen.add(r.to); };
  for (const h of handlers) if (h.event === event) follow(h);
  for (const tag of seen) {
    for (const h of handlers) if (h.from === tag) {
      if (h.event === event) return false;
      follow(h);
    }
  }
  return seen.size > 0;
}

function field(fields, sites, k) {
  if (!sites.length || !sites.every(t => Object.hasOwn(t.s.shape,k))) return;
  const name = [sites[0].s.operation,...k.split(".").slice(1).map(wireKey)].join(".");
  const rows = fields.filter(f => f.name === name);
  if (rows.length === 1 && sites.every(t => rows[0].lines.includes(t.s.line))) return rows[0];
}

// Two accepted copies can agree for reasons the send expressions do
// not reveal. Never invert arbitrary arithmetic, a delimiter between
// different inputs, or two uses of an event that can happen twice.
function learned(all, issued) {
  const args = new Map();
  for (const k of Object.keys(issued[0]?.s.shape ?? {})) {
    const f = field(all, issued, k);
    if (!f) continue;
    const path = f.joined ? singleArgument(normal(f.term)) : f.term[0] === "arg" ? f.term : undefined;
    if (path) args.set(JSON.stringify(path), f);
  }
  return args;
}

function leaves(term) {
  if (term.length === 3 && ["+", "-", "*", "/"].includes(term[0]))
    return [...leaves(term[1]), ...leaves(term[2])];
  if (["lit", "bool", "int"].includes(term[0])) return [];
  return [term];
}

function justification(g, f, args, occurrence) {
  const given = new Set(), fixed = new Set();
  let level = 0, usesInput = false;
  for (const path of leaves(f.term)) {
    if (path[0] === "input" && occurrence && path[1] === g.h.event) usesInput = true;
    else if (path[0] !== "arg") return;
    else {
      const request = args.get(JSON.stringify(path));
      if (request) given.add(request);
      else {
        const key = g.row.startChecks?.equal.find(k => JSON.stringify(k.split(".").slice(1).map(wireKey)) ===
          JSON.stringify(path.slice(1)));
        if (key) fixed.add(key);
        else if (g.keyField && path[1] === wireKey(g.keyField.slice(6))) level = Math.max(1,level);
        else level = 2;
      }
    }
  }
  return { mode: ["exchange", "sameKey", "sameStart"][level], source: f,
    ...(usesInput && { occurrence }), ...(given.size && { requestFields: [...given] }),
    ...(fixed.size && { fixedArguments: [...fixed] }) };
}

export function proveTerms(plan, groups) {
  const { all, direct } = plan.exchangeTerms;
  for (const g of groups) {
    if (g.row.reason || !g.proved) continue;
    const args = learned(all,g.issued);
    const once = unique(plan.handlers,g.h.event);
    const local = g.targets.every(t => t.direct) &&
      direct.filter(r => r.state === g.h.from && r.event === g.h.event);
    for (const k of g.fields) {
      for (const [fields, occurrence] of [
        [local?.length === 1 ? local[0].fields : [], "same-decision"],
        [all, once ? "only-handler-occurrence" : null],
      ]) {
        const f = field(fields,g.targets,k);
        if (!f) continue;
        const proof = justification(g,f,args,occurrence);
        if (!proof) continue;
        const prior = g.proved.get(k);
        if (prior && g.row.checks.indexOf(prior) < g.row.checks.indexOf(proof.mode)) continue;
        if (prior === proof.mode) {
          // A second derivation can explain which occurrence was used.
          // Keep the local one if both direct and global reasoning work.
          if (g.terms?.has(k) || !(proof.occurrence || proof.fixedArguments)) continue;
          proof.alsoScalar = true;
        }
        g.proved.set(k,proof.mode);
        (g.terms ??= new Map()).set(k,proof);
      }
    }
  }
}

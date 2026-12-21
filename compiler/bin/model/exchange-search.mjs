// Try pairs of independently solved prefixes. Models are input suggestions,
// never evidence of an exchange. Different prefixes can use different
// routes. Give short prefixes on each branch a turn before unrolling loops.
import { isolated } from "../core/solver.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixes, query, rename, solve } from "./source-prefix.mjs";
import { model } from "./solver-values.mjs";

const same = (x,y) => "(= " + x + " " + y + ")";
const input = k => !k.includes("#") && (k === "input" || k.startsWith("input."));
const shifted = (term, offset) => term.replace(/\b([xt])(\d+)_/g, (_, id, n) => id + (Number(n)+offset) + "_");

function* options(g, path) {
  const target = path.at(-1);
  const anchor = target.direct ? path.length-1 : path.findLastIndex((x,i) => i < path.length-1 && x.h === g.h);
  if (anchor < 0) return;
  if (g.row.source === "caller") { yield { path, anchor }; return; }
  for (let i = anchor - 1; i >= 0; i--) {
    for (const site of g.issued) if (site.r === path[i].r) yield { path, anchor, issue: i, request: site.s };
    if (path[i].r.entered) break;
  }
}

function variables(p, offset) {
  const { path, request, issue, anchor, q } = p;
  const field = (k,i) => rename(path[i].h.vars[k], i + offset);
  const end = path.length - 1;
  const conditions = [shifted(q.test, offset), rename(path[end].s.when, end + offset)];
  if (request) conditions.push(rename(request.when, issue + offset));
  const observed = {};
  if (request) for (const [k,x] of Object.entries(request.fields))
    if (!k.includes("#") && Object.hasOwn(request.shape,k)) observed[k] = rename(x, issue + offset);
  for (const k of Object.keys(path[anchor].h.vars).filter(input)) observed[k] = field(k, anchor);
  const issued = Object.fromEntries(Object.entries(path[end].s.fields)
    .map(([k,x]) => [k, rename(x, end + offset)]));
  return { path, anchor, issue, observed, issued, q, conditions, immediate: shifted(q.immediate, offset),
    values: q.variables.map(v => ({ ...v, id: shifted(v.id, offset), field: offset + ":" + v.field })) };
}

function* pairs(paths) {
  for (const a of paths) yield [a,a];
  for (const [i,a] of paths.entries()) for (const b of paths.slice(i+1)) yield [a,b];
}

// First hold the whole input schedule fixed on a shared path. Also try
// independent schedules to expose differences caused by other inputs.
// Replaying checks the complete request and reply even if only some
// fields could be modeled here.
function conditions(a, b, open, fixed, all = false) {
  const terms = [...a.conditions];
  if (fixed) terms.push(a.immediate);
  if (b) {
    terms.push(...b.conditions);
    if (fixed) terms.push(b.immediate);
    for (const [k,x] of Object.entries(a.observed)) if (b.observed[k]) terms.push(same(x,b.observed[k]));
    if (fixed && a.path === b.path) {
      for (const [i,v] of a.q.variables.entries()) if (!v.field.startsWith("0:"))
        terms.push(same(a.values[i].id, b.values[i].id));
    }
    const differences = open.filter(k => a.issued[k] && b.issued[k])
      .map(k => "(distinct " + a.issued[k] + " " + b.issued[k] + ")");
    if (!differences.length) return;
    if (all && differences.length === 1) return;
    terms.push(all ? and(differences) : or(differences));
  }
  return and(terms);
}

// A solver colour stands for an entire string. Try the actual spelling
// of an assembled label when this handler compares it with caller input.
// This can suggest a different model. Only guarded execution can accept it.
function textCandidates(plan,h,fields,start) {
  if (!plan.textComparisons?.length || !plan.joins?.length) return [];
  const values = new Map(plan.strings.map((s,i) => [String(i),s])), targets = new Map();
  for (const [k,id] of Object.entries(h.vars)) {
    const value = k.startsWith("start.") ? start[k] : fields[k];
    if (typeof value !== "string") continue;
    values.set(id,value);
    if (input(k)) targets.set(id,k);
  }
  if (!targets.size) return [];
  const joined = new Map();
  for (const [out,x,y] of plan.joins) {
    if (!values.has(x) || !values.has(y)) continue;
    const value = values.get(x) + values.get(y);
    if (value.length > 4096) continue;
    values.set(out,value);
    joined.set(out,value);
  }
  const candidates = [];
  for (const [x,y] of plan.textComparisons) for (const [a,b] of [[x,y],[y,x]]) {
    const k = targets.get(a), v = joined.get(b);
    if (k && v !== undefined && v !== fields[k] && !candidates.some(c => c[k] === v)) {
      candidates.push({ ...fields, [k]:v });
      if (candidates.length === 4) return candidates;
    }
  }
  return candidates;
}

function steps(p, values, plan) {
  const fields = p.path.map(() => ({}));
  for (const v of p.values) {
    const [,i,key] = v.field.split(":");
    fields[i][key] = values[v.field];
  }
  return { anchor: p.anchor, issue: p.issue, steps: p.path.map(({ h, r },i) =>
    ({ from: h.from, event: h.event, to: r.to, fields: fields[i], text: textCandidates(plan,h,fields[i],fields[0]) })) };
}

// Give priority to paths which could answer distinct issued calls.
// The scalar projection may omit sends. Never discard a path or prove
// anything from this ranking.
function lacksIssue(path) {
  const counts = new Map();
  for (const {h,r} of path) {
    if (h.event?.includes("::")) {
      const op = h.event.split("::")[0];
      if (!counts.get(op)) return true;
      counts.set(op,counts.get(op)-1);
    }
    for (const s of r.sends ?? []) counts.set(s.operation,(counts.get(s.operation) ?? 0)+1);
  }
  return false;
}

export function* suggestions(plan, g, bounds, stats, gaps) {
  const paths = [];
  const candidates = prefixes(plan, g.targets, bounds, gaps);
  for (const path of candidates.sort((a,b) => Number(lacksIssue(a))-Number(lacksIssue(b)))) {
    for (const option of options(g, path)) {
      paths.push({ ...option, q: query(path, plan, bounds) });
      if (paths.length >= bounds.prefixes) break;
    }
    if (paths.length >= bounds.prefixes) { gaps.add("prefixes"); break; }
  }
  stats.paths += paths.length;
  if (!paths.length) { gaps.add("no matching prefix"); return; }
  const open = g.fields.filter(k => !["exchange","sameKey"].includes(g.proved.get(k)));
  const jobs = [];
  // A deterministic transformation can still produce a different record.
  // Search for a witness in a single prefix without varying any inputs
  // between runs. Keep the ordinary paired search independent.
  const questions = g.records.filter(({ write }) => !g.kept.has(write));
  if (questions.length) for (const x of paths) {
    const a = variables(x,0);
    const changed = questions.flatMap(({ request,write }) => {
      const before = a.observed[request], after = a.issued[write];
      return before && after ? ["(distinct " + before + " " + after + ")"] : [];
    });
    if (changed.length) jobs.push({ sides:[a], record:true, test: and([...a.conditions, or(changed)]) });
  }
  if (open.length) {
    const paired = [...pairs(paths)];
    for (const fixed of [true,false]) for (const all of [true,false]) for (const [x,y] of paired) {
      const a = variables(x, 0), b = variables(y, x.path.length);
      const test = conditions(a,b,open,fixed,all);
      if (test) jobs.push({ sides:[a,b], test });
    }
  }
  for (const fixed of [true,false]) for (const x of paths) {
    const a = variables(x, 0);
    jobs.push({ sides:[a], test: conditions(a,null,open,fixed) });
  }
  const length = job => job.sides.reduce((n,s) => n + s.path.length,0);
  const n = Math.max(...jobs.map(length));
  requireThat(n * plan.smt.length <= bounds.bytes, "Paired prefix header too large");
  const head = Array.from({ length:n }, (_,i) => rename(plan.smt,i));
  const checks = solve(head.join("") + jobs.map(j =>
    isolated(j.test)).join(""), bounds).split("\n");
  requireThat(checks.length === jobs.length && checks.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete paired prefix search");
  stats.queries += jobs.length;
  if (checks.includes("unknown")) gaps.add("unknown");
  let paired = 0, record = 0;
  for (const [i,job] of jobs.entries()) {
    if (checks[i] !== "sat") continue;
    if (job.record && ++record > bounds.recordAttempts) { gaps.add("record attempts"); continue; }
    if (job.sides.length === 2 && ++paired >= bounds.attempts) { gaps.add("paired attempts"); continue; }
    if (stats.assignments >= bounds.assignments) { gaps.add("assignments"); return; }
    const values = job.sides.flatMap(s => s.values);
    const script = head.slice(0, length(job)).join("") + "(assert " + job.test + ")\n(check-sat)\n" +
      "(get-value (" + values.map(v => v.id).join(" ") + "))\n";
    const answer = solve(script, bounds);
    requireThat(answer.startsWith("sat\n"), "Could not reproduce selected exchange prefix");
    const assignment = model({ variables: values, strings: plan.strings }, answer.slice(4));
    stats.assignments++;
    yield { record: job.record, sides: job.sides.map(s => ({ ...steps(s,assignment,plan), alternatives: job.sides.length === 1 })), digest: hash(script) };
  }
}

// The selected occurrence stays fixed even when another event of
// the same kind follows. The two suffixes can take different routes
// and receive different inputs, including later caller payloads.
export function continuationAssignment(plan,left,right,goals,bounds,all,keepPrefix) {
  const count=left.path.length+right.path.length;
  requireThat(count*plan.smt.length<=bounds.bytes,"Continuation header too large");
  const a=variables(left,0), b=variables(right,left.path.length);
  const differing=conditions(a,b,goals,false,all && goals.length>1);
  if (!differing) return;
  const terms=[a.immediate,b.immediate,differing];
  if (keepPrefix) for (const [i,v] of a.q.variables.entries()) {
    if (Number(v.field.split(":")[0])<=a.anchor) terms.push(same(a.values[i].id,b.values[i].id));
  }
  const test=and(terms);
  const head=Array.from({length:count},(_,i)=>rename(plan.smt,i)).join("");
  const script=head+"(assert "+test+")\n(check-sat)\n";
  if (solve(script,bounds)!=="sat") return;
  const values=[...a.values,...b.values];
  const full=script+"(get-value ("+values.map(v=>v.id).join(" ")+"))\n";
  const answer=solve(full,bounds);
  if (!answer.startsWith("sat\n")) return;
  const assignment=model({variables:values,strings:plan.strings},answer.slice(4));
  return {sides:[a,b].map(s=>steps(s,assignment,plan)),digest:hash(full)};
}

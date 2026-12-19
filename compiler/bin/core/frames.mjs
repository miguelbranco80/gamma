// A second release question restricted to successful decisions of the
// earlier program, starting fresh. Reuse the typed migration predicate.
// Never restrict old decisions to the solver's first example.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { and } from "../model/induction-logic.mjs";
import { hash,requireThat,same } from "../model/load.mjs";
import { migrationQueries,savedNames } from "../model/migration-targets.mjs";
import { migrateValue } from "../model/migration-value.mjs";
import { atoms,priorTerm } from "../model/source-product.mjs";
import { active,eq,fields,implies,not } from "./graph.mjs";
import { prove } from "./proof.mjs";
import { committed,solve } from "./questions.mjs";

const kind = t=>t === "String" ? "string" : t === "Bool" ? "boolean" : "number";

// The old program and the migration can number the same literal
// differently. Extend the old dictionary, and translate each migration
// input back to it. Unknown or inactive values remain unconstrained.
export function onCommit(base,q) {
  const {graph} = base, {plan} = graph;
  const {strings,translate} = atoms(q.strings,plan.strings,1024);
  const header = base.header+priorTerm(q.search.definitions);
  const model = {...base,header,graph:{...graph,plan:{...plan,strings}}};
  const missing = new Set();
  const state = graph.states.get(q.label);
  requireThat(state && !/\b[xt]0\d+\b/.test(base.header),"Ambiguous migration namespace");
  const cases = base.steps.filter(s=>s.r.to === q.label).map(s=>{
    const names = savedNames(Object.keys(s.post));
    const types = {...fields(s.h),...fields(state)};
    const terms = [priorTerm(q.search.failure)];
    for (const {id,field,type} of q.variables) {
      const k = names.get(field);
      if (!k) { missing.add(field); continue; }
      requireThat(types[k] && kind(types[k]) === type,"Different input type for "+field);
      const value = translate(id,type === "string" ? "String" : null);
      terms.push(implies(active(s.post,k),eq(s.post[k],value)));
    }
    return committed(s,not(and(terms)));
  });
  return {model,question:{id:"frame/"+q.label,kind:"migration",quantifier:"every",label:q.label,
    digest:hash(q.smt),unprojected:[...missing].sort(),cases}};
}

export function commitFrames(compiler,old,current,comparison,out) {
  requireThat(comparison.before?.digest === old.input.graph.plan.digest,"Different program in earlier proof");
  const m = comparison.migration, targets = [];
  const report = {arms:[],scope:"Typed snapshots committed from a fresh earlier launch. "+
    "Excludes preloaded or migrated rows, other stores and pending work."};
  if (!m.arms?.length) {
    report.reason = m.reason ?? "No matching schema";
    return {report,targets};
  }
  const tags = [...old.input.graph.states.keys()].sort();
  requireThat(same(tags,m.arms.map(a=>a.tag).sort()),"Changed earlier state inventory");
  const failed = m.obligations?.some(q=>q.status === "model" && q.example?.replayed);
  const queries = failed ? migrationQueries(compiler,[old.file,current.file],comparison) : [];
  const dir = out && join(out,"frames");
  if (dir && queries.length) mkdirSync(dir,{mode:0o700});
  let base = old.model;
  for (const arm of m.arms) {
    const {tag,method,obligation} = arm;
    const row = {tag,method,status:"open"};
    report.arms.push(row);
    if (method === "copy") {
      Object.assign(row,{status:"proved",basis:"copy"});
      continue;
    }
    const item = m.obligations[obligation];
    requireThat(item.label === tag,"Changed migration arm");
    row.obligation = obligation;
    if (item.status === "proved") {
      Object.assign(row,{status:"proved",basis:"typed"});
      continue;
    }
    const q = queries.find(q=>q.label === tag);
    if (!q) {
      row.reason = item.reason ?? item.error ?? "No checked migration question";
      continue;
    }
    if (!base) {
      // A previous local endpoint has no standalone search. Certify its
      // ordinary decisions with unconstrained partners before reuse.
      const checked = prove(old.input.graph,{},dir);
      base = checked.model;
      report.induction = checked.proof;
    }
    const {model,question} = onCommit(base,q);
    const {rows,proofs} = solve(model,[question],dir,"frame-"+obligation+"-");
    row.symbolic = rows[0];
    row.proof = proofs.obligations;
    if (["proved","excluded"].includes(row.symbolic.status)) {
      Object.assign(row,{status:"proved",basis:row.symbolic.status === "excluded" ? "unreachable" : "induction"});
    } else {
      row.reason = row.symbolic.reason ?? "The old invariant permits a change";
      targets.push({row,model,question,migration:q});
    }
  }
  return {report,targets};
}

export function commitCheck(report) {
  const first = report.arms.find(a=>a.status === "refuted") ?? report.arms.find(a=>a.status !== "proved");
  const reason = first ? first.tag+" · "+first.reason : report.reason;
  return {id:"upgrade/commits",status:first?.status ?? (report.arms.length ? "proved" : "open"),...(reason && {reason})};
}

// Read both databases at the actual cut. A new private value may have
// no visible effect on this suffix. The earlier control must have
// reproduced its suffix, even in the case of a rejected migration.
export function recordFrames(report,old,current,runs) {
  const computed = new Map(report.arms.filter(a=>a.method === "calculation").map(a=>[a.tag,a]));
  if (!computed.size) return;
  for (const run of runs) {
    const seen = new Set();
    for (const cut of run.rows ?? []) {
      if (!cut.candidate || seen.has(cut.before)) continue;
      seen.add(cut.before);
      const before = run.observations[cut.control[0]].image;
      requireThat(hash(JSON.stringify(before)) === cut.before,"Changed earlier migration input");
      const after = run.observations[cut.candidate[0]]?.image;
      const place = run.trace !== undefined ? {trace:run.trace} : {size:run.size};
      for (const [index,owner] of before.owners.entries()) {
        if (owner.machine !== old.machine.name) continue;
        const row = computed.get(owner.state.tag);
        if (!row) continue;
        requireThat(owner.schema === old.machine.version,"Different earlier schema");
        const {change,error,result,phase} = migrateValue([old,current],owner);
        if (after) {
          const next = after.owners.find(o=>o.machine === owner.machine && o.id === owner.id);
          requireThat(next && next.schema === current.machine.version && !error &&
            same(next.context,owner.context) && same(next.state,result),
            "Saved migration differs from generated result in "+row.tag);
        }
        row.tested = (row.tested ?? 0)+1;
        if (!(change || error) || row.execution) continue;
        requireThat(row.status !== "proved","Migration proof contradicted by earlier commit in "+row.tag);
        const which = run.trace !== undefined ? "run "+run.trace : "batch size "+run.size;
        const location = which+" after input "+cut.after;
        row.status = "refuted";
        row.reason = location+" · "+(error ? error.name+" during "+phase : "changed "+change.path);
        row.execution = {...place,after:cut.after,owner:index,control:cut.control[0],
          candidate:cut.candidate[0],...(error ? {phase,error} : {change})};
      }
    }
  }
}

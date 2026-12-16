// Share the old decision's assigned values with the migration question.
// We need a reachable *violation*, which may be completely different from
// the first unrelated pair of context and saved record returned by Z3.
import { spawnSync } from "node:child_process";
import { hash, requireThat, wireKey } from "./load.mjs";
import { and } from "./induction-logic.mjs";
import { atoms, priorTerm } from "./source-product.mjs";
import { proposals } from "./source-prefix.mjs";

function questions(compiler,files,proof) {
  const r = spawnSync(compiler,["__refine-plan", ...files],
    { encoding:"utf8", timeout:12000, maxBuffer:16 << 20 });
  requireThat(r.status === 0, "No migration search plan");
  const raw = JSON.parse(r.stdout);
  requireThat(hash(raw.before) === proof.before.digest && hash(raw.after) === proof.after.digest,
    "Build changed since migration check");
  return proof.migration.obligations.flatMap((item,i) => {
    if (item.status !== "model" || !item.example?.replayed) return [];
    const query = raw.migration.pending.checks[i].query;
    requireThat(query.kind === "migration" && query.label === item.label &&
      hash(query.smt) === item.digest && query.search, "Mismatched migration question");
    return [query];
  });
}

function targets(plan,q,translate,gaps) {
  const state = plan.states.find(s => s.tag === q.label);
  requireThat(state, "Missing old state " + q.label);
  const names = new Map(Object.keys({ ...plan.context,...state.shape }).map(k => {
    const [role,...parts] = k.split(".");
    return [[role === "start" ? "context" : "value",...parts.map(wireKey)].join("."),k];
  }));
  const search = [];
  for (const h of plan.handlers) for (const r of h.routes) {
    if (r.to !== q.label) continue;
    const terms = [r.when,priorTerm(q.search.failure)];
    for (const { id,field,type } of q.variables) {
      const k = names.get(field);
      const term = field.startsWith("context.") ? h.vars[k] : r.updates[k];
      if (term === undefined) { gaps.add("Unprojected migration field " + field); continue; }
      terms.push("(= " + term + " " + translate(id,type === "string" ? "String" : null) + ")");
    }
    search.push({ h, goal:and(terms), target:{ state:r.to,line:r.line,obligation:hash(q.smt) } });
  }
  return search;
}

export function* migrationInputs(compiler,files,proof,plan,report,gaps) {
  const { bounds } = report;
  const work = questions(compiler,files,proof);
  if (work.length > bounds.questions) gaps.add("questions");
  for (const q of work.slice(0,bounds.questions)) {
    // Keep the program's string ordinals. Remap only the migration
    // query, including any literals introduced by the new code.
    const { strings,translate } = atoms(q.strings,plan.strings,bounds.literals);
    const linked = { ...plan,strings,smt:plan.smt + priorTerm(q.search.definitions) };
    const row = { state:q.label, explored:{ paths:0,satisfiable:0,assignments:0 } };
    report.questions.push(row);
    yield* proposals(linked,targets(plan,q,translate,gaps),row,gaps,bounds);
  }
}

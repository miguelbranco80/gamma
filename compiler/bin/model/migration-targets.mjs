// Share the old decision's assigned values with the migration question.
// We need a reachable *violation*, which may be completely different from
// the first unrelated pair of context and saved record returned by Z3.
import { spawnSync } from "node:child_process";
import { hash, requireThat, wireKey } from "./load.mjs";
import { and } from "./induction-logic.mjs";
import { atoms, priorTerm } from "./source-product.mjs";
import { proposals } from "./source-prefix.mjs";

export function migrationQueries(compiler,files,proof) {
  const r = spawnSync(compiler,["__refine-plan", ...files],
    { encoding:"utf8", timeout:12000, maxBuffer:16 << 20 });
  requireThat(r.status === 0, "No migration search plan");
  const raw = JSON.parse(r.stdout);
  requireThat(hash(raw.before) === proof.before.digest && hash(raw.after) === proof.after.digest,
    "Build changed since migration check");
  const {checks} = raw.migration.pending;
  requireThat(checks.length === proof.migration.obligations.length, "Changed migration inventory");
  return proof.migration.obligations.flatMap((item,i) => {
    if (item.status !== "model" || !item.example?.replayed) return [];
    const query = checks[i].query;
    requireThat(query?.kind === "migration" && query.label === item.label &&
      hash(query.smt) === item.digest && query.search &&
      hash(JSON.stringify(query)) === item.planDigest, "Mismatched migration question");
    return [query];
  });
}

// A name belongs to the generated reader. Never guess the original
// spelling by trying to undo camel case or the encoding of sum tags.
export function savedNames(keys) {
  const names = new Map();
  for (const k of keys) {
    const [role,...parts] = k.split(".");
    if (role !== "start" && role !== "saved") continue;
    const wire = [role === "start" ? "context" : "value",...parts.map(wireKey)].join(".");
    requireThat(!names.has(wire), "Ambiguous projection of " + wire);
    names.set(wire,k);
  }
  return names;
}

function targets(plan,q,translate,gaps) {
  const state = plan.states.find(s => s.tag === q.label);
  requireThat(state, "Missing old state " + q.label);
  const names = savedNames(Object.keys({ ...plan.context,...state.shape }));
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
  const work = migrationQueries(compiler,files,proof);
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

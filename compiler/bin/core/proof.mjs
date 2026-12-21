// Search and checking are deliberately separate. No answer from a
// candidate round or a concrete execution is a premise of certification.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkEffects } from "../model/decision-coverage.mjs";
import { proposeRelations } from "../model/relations.mjs";
import { invariant } from "../model/induction-logic.mjs";
import { hash, requireThat, same } from "../model/load.mjs";
import { attempts, product } from "./graph.mjs";
import { grouped, preservation } from "./preservation.mjs";

export function z3(input, args = ["-in", "-smt2", "-T:8"]) {
  requireThat(!input || input.length <= 16 << 20, "Solver input budget exceeded");
  const r = spawnSync("z3", args, { encoding: "utf8", timeout: 12000, maxBuffer: 16 << 20, input });
  if (r.error) throw r.error;
  requireThat(!r.status && !r.stderr.trim(), (r.stderr.trim() || r.stdout.trim() || "Z3 failed").slice(0, 500));
  return r.stdout.trim();
}

// Archive exactly what was asked, in order. A timeout or broken solver
// is never interpreted as unsat, including in a partially answered batch.
function scriptFor(header,jobs) {
  return header + jobs.map(({ id, term, note }) => {
    requireThat(/^[\w./-]+$/.test(id) && typeof term === "string", "Invalid obligation");
    return `; ${note ?? id}\n(push 1)\n(assert ${term})\n(check-sat)\n(pop 1)\n`;
  }).join("");
}

export function queries(header, jobs, name, out, validate) {
  const script = scriptFor(header,jobs);
  const answers = jobs.length ? z3(script).split(/\s+/) : [];
  requireThat(answers.length === jobs.length && answers.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete solver response for " + name);
  validate?.(answers);
  const proof = { digest: hash(script), expected: answers, obligations: jobs.map(j => j.id) };
  if (out) {
    proof.file = name + ".smt2";
    writeFileSync(join(out,proof.file), script, { flag: "wx" });
  }
  return { answers, proof };
}

export function relationCertificate(model) {
  const { header,jobs } = grouped(model,preservation(model));
  return scriptFor(header,jobs);
}

function certify(model, out, { combined, name = "induction" } = {}) {
  const checks = preservation(model);
  const { header, jobs } = combined ? grouped(model,checks) : {header:model.header,jobs:checks};
  const expected = combined ? ["sat","unsat"] : jobs.map(()=>"unsat");
  const { proof } = queries(header,jobs,name,out,answers=>{
    const failed = answers.findIndex((a,i)=>a!==expected[i]);
    requireThat(failed < 0,combined ? "Failed to certify the final inductive facts" :
      "Uncertified induction at "+jobs[failed]?.id);
  });
  if (combined) proof.solver = z3("",["--version"]);
  return proof;
}

// Every consumer has one pass for proposing and one for certification.
// A runtime product is rebuilt from the checked decisions before use.
// Marked relations and source projections also require a nonempty start.
function inferAndCheck(model,out,options) {
  const stats = proposeRelations(model,options.search);
  const final = options.rebuild ? options.rebuild(model.states) : model;
  return { model:final, stats, proof:certify(final,out,options) };
}

export function inductRelations(model,out,file,search) {
  const { stats,proof } = inferAndCheck(model,out,{combined:true,name:file?.replace(/\.smt2$/,""),search});
  return { stats,proof };
}

function checked(graph) {
  checkEffects(graph.plan);
  requireThat(graph.plan.guards && graph.plan.assignments && graph.plan.localReplyValues,
    "Missing source correspondence checks");
  const rebuilt = attempts(graph.plan);
  for (const part of ["nodes","edges","sites","states"])
    requireThat(same(graph[part],rebuilt[part]),"Changed attempt graph " + part);
  return rebuilt;
}

function rebuild(graph, observer, proposed) {
  // Reconstruct each edge and check the full conjunction, including every
  // entry. An empty launch is a separate question, never a required sat.
  const model = product(checked(graph), observer);
  requireThat(proposed.size === model.states.size, "Changed invariant inventory");
  for (const [tag, s] of model.states) {
    const p = proposed.get(tag);
    const available = new Set(s.facts.map(f => JSON.stringify(f)));
    requireThat(p?.tag === tag && typeof p.excluded === "boolean" &&
      p.facts.every(f => available.has(JSON.stringify(f))), "Unknown invariant at " + tag);
    s.excluded = p.excluded;
    s.facts = structuredClone(p.facts);
  }
  return model;
}

export function verifyInvariants(graph, observer, proposed, out, prefix = "") {
  const model = rebuild(graph,observer,proposed);
  return { model, proof:certify(model,out,{name:prefix+"induction"}) };
}

export function prove(graph, observer, out) {
  return inferAndCheck(product(checked(graph),observer),out,{
    rebuild:proposed=>rebuild(graph,observer,proposed)
  });
}

export function premise(model, node) {
  return invariant(model.states.get(node.h.from), model.inputs.get(node));
}

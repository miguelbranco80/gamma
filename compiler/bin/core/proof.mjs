// Search and checking are deliberately separate. No answer from a
// candidate round or a concrete execution is a premise of certification.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkEffects } from "../model/decision-coverage.mjs";
import { proposeRelations } from "../model/induction.mjs";
import { and, invariant } from "../model/induction-logic.mjs";
import { hash, requireThat, same } from "../model/load.mjs";
import { attempts, not, product } from "./graph.mjs";

export function z3(input, args = ["-in", "-smt2", "-T:8"]) {
  requireThat(!input || input.length <= 16 << 20, "Solver input budget exceeded");
  const r = spawnSync("z3", args, { encoding: "utf8", timeout: 12000, maxBuffer: 16 << 20, input });
  if (r.error) throw r.error;
  requireThat(!r.status && !r.stderr.trim(), (r.stderr.trim() || r.stdout.trim() || "Z3 failed").slice(0, 500));
  return r.stdout.trim();
}

// Archive exactly what was asked, in order. A timeout or broken solver
// is never interpreted as unsat, including in a partially answered batch.
export function queries(header, jobs, name, out) {
  const script = header + jobs.map(({ id, term }) => {
    requireThat(/^[\w./-]+$/.test(id) && typeof term === "string", "Invalid obligation");
    return `; ${id}\n(push 1)\n(assert ${term})\n(check-sat)\n(pop 1)\n`;
  }).join("");
  const answers = jobs.length ? z3(script).split(/\s+/) : [];
  requireThat(answers.length === jobs.length && answers.every(x => ["sat","unsat","unknown"].includes(x)),
    "Incomplete solver response for " + name);
  const proof = { digest: hash(script), expected: answers, obligations: jobs.map(j => j.id) };
  if (out) {
    proof.file = name + ".smt2";
    writeFileSync(join(out,proof.file), script, { flag: "wx" });
  }
  return { answers, proof };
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

export function verifyInvariants(graph, observer, proposed, out, prefix = "") {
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
  const checks = model.steps.map(({ id, h, r, guard, pre, post }) => ({
    id: (h.from === null ? "entry/" : "preserve/") + id,
    term: and([invariant(model.states.get(h.from), pre), guard, not(invariant(model.states.get(r.to), post))])
  }));
  const { answers, proof } = queries(model.header, checks, prefix+"induction", out);
  requireThat(answers.every(a => a === "unsat"), "Uncertified induction at " +
    checks[answers.findIndex(a => a !== "unsat")]?.id);
  return { model, proof };
}

export function prove(graph, observer, out) {
  const search = product(checked(graph), observer);
  const stats = proposeRelations(search);
  const { model, proof } = verifyInvariants(graph, observer, search.states, out);
  return { model, stats, proof };
}

export function premise(model, node) {
  return invariant(model.states.get(node.h.from), model.inputs.get(node));
}

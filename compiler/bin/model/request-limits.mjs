// Recheck operation-wide numeric facts over every decision that issues
// the request. This pass is independent of exact outgoing equations.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isolated } from "../core/solver.mjs";
import { and, or, invariant, holds } from "./induction-logic.mjs";
import { available, historyModel, hypotheses, relation, residues } from "./limit-history.mjs";
import { hash, requireThat, same } from "./load.mjs";

function instances(model, { sites, field }) {
  return sites.map(({ step,send }) => {
    const { h, pre, post, guard } = step;
    const vars = residues({ ...post, ...send.fields }, [field], model.hints);
    return { vars, enabled:and([guard, invariant(model.states.get(h.from), pre), send.when]),
      label: (h.from === null ? "init" : h.from + " on " + h.event) + " at L" + send.line };
  });
}

const satisfies = (vars, field, fact) => and([available(vars, fact), holds(vars, relation(field, fact))]);
const nonzero = (vars, field) => holds(vars, { a:field, op:"!=", b:0 });

// Suppress equalities (already handled by outgoing), implied weaker
// margins, zero-only divisibility and proper factors of a proven multiple.
function strongest(facts, canBeNonzero) {
  return facts.filter(f => {
    if (f.op === "multipleOf") return canBeNonzero && !facts.some(g =>
      g.op === "multipleOf" && g !== f && g.factor % f.factor === 0);
    const same = facts.filter(g => g.source === f.source && g.event === f.event);
    const lower = Math.max(...same.filter(g => g.op === ">=").map(g => g.shift));
    const upper = Math.min(...same.filter(g => g.op === "<=").map(g => g.shift));
    if (lower === upper) return false;
    // Report a relaxed inequality only as the other edge of a band.
    return f.op === ">=" ? f.shift === lower && (lower >= 0 || upper <= 0) :
      f.shift === upper && (upper <= 0 || lower >= 0);
  });
}

function infer(model, check, retry) {
  const rows = [];
  let possibleFields = 0, checks = 0;
  for (const goal of model.goals) {
    const { operation, kind, field, refs } = goal;
    const proposed = hypotheses(refs, model.hints);
    const candidates = retry ? proposed.filter(f => retry.some(c =>
      c.subject === operation && c.field === field && same(f,c.fact))) : proposed;
    if (retry && !candidates.length) continue;
    checks += 2 + candidates.length;
    const sites = instances(model, goal);
    let prefix = model.header;
    for (const [i,site] of sites.entries()) {
      prefix += `(define-fun issuing${i} () Bool ${site.enabled})\n`;
    }
    const any = predicate => or(sites.map(({ vars },i) => and(["issuing" + i,predicate(vars)])));
    const [possible, canBeNonzero, ...failures] = check(prefix, [
      any(() => "true"), any(vars => nonzero(vars, field)),
      ...candidates.map(f => any(vars => "(not " + satisfies(vars,field,f) + ")")),
    ]);
    if (!possible) continue;
    possibleFields++;
    const proved = candidates.filter((_,i) => !failures[i]);
    const facts = retry ? proved.filter(f => f.op !== "multipleOf" || canBeNonzero) : strongest(proved,canBeNonzero);
    const lines = [...new Set(goal.sites.map(s => s.send.line))].sort((a,b) => a-b);
    if (facts.length) rows.push({ operation, kind, field, lines, facts });
  }
  return { rows, possibleFields, checks };
}

function certify(model, rows, history, solve, out, prefix) {
  let script = "; Uses request history induction SHA256 " + history.digest + "\n" + model.header;
  const failures = [], expected = [];
  for (const { operation, field, facts } of rows) {
    const sites = instances(model, model.goals.find(g => g.operation === operation && g.field === field));
    const multiple = facts.some(f => f.op === "multipleOf");
    const title = "; " + operation + " " + field;
    script += title + (multiple ? " can be nonzero" : " can issue") + " in the abstraction\n" +
      isolated(or(sites.map(({ vars, enabled }) =>
        multiple ? and([enabled, nonzero(vars, field)]) : enabled)));
    expected.push("sat");
    for (const { vars, enabled, label } of sites) {
      const claim = and(facts.map(f => satisfies(vars,field,f)));
      failures.push(title + " in " + label + " " + JSON.stringify(facts) + "\n" +
        and([enabled, "(not " + claim + ")"]));
    }
  }
  script += "; Any issuing step violating any printed fact? Expect unsat.\n(assert (or\n" +
    failures.join("\n") + "\n))\n(check-sat)\n";
  expected.push("unsat");
  requireThat(script.length < (16 << 20) && solve(script).replaceAll("\r","") === expected.join("\n"),
    "Could not recertify outgoing numeric limits");
  const proof = { digest:hash(script), requires:history.digest, solver:history.solver, expected };
  if (out) {
    proof.file = prefix + "request-limits.smt2";
    writeFileSync(join(out, proof.file), script, { flag:"wx" });
  }
  return proof;
}

export function requestLimits(plan, check, solve, out, inductRelations, retry) {
  try {
    const model = historyModel(plan,retry);
    if (!model) return { status:"none",rows:[] };
    const prefix = retry ? "rechecked-" : "";
    const history = inductRelations(model, out, prefix + "request-history.smt2");
    const { rows, possibleFields, checks } = infer(model, check, retry);
    const stats = { fields:model.goals.length, possibleFields, checks, history:history.stats };
    if (!rows.length) return { status:"none", rows, stats, history:history.proof };
    const proof = certify(model, rows, history.proof, solve, out, prefix);
    // A settled adapter reply can also have been ignored. Preserve exactly
    // which source states handle each reading used by a proved inequality.
    const replies = new Set(rows.flatMap(r => r.facts.map(f => f.event)).filter(e => e?.includes("::")));
    const replyHandlers = plan.handlers.filter(h => replies.has(h.event)).map(({ from,event }) => ({ from,event }));
    return { status:"proved", rows, stats, history:history.proof, proof, replyHandlers,
      scope:"All new requests on successful decisions from validated fresh starts. Last input includes the current handled event and FIFO replay.",
      limits:"An abstract issuing step exists for each reported field. This does not establish reachability, delivery, or the accuracy of any reading." };
  } catch (error) {
    return { status:"unverified", rows:[], error:error.message.slice(0, 300) };
  }
}

// An additive check for unresolved E0417s. The question is one scalar's
// admission at a time, irrespective of which values reach a deployment.
// Keep this separate from whole-program equivalence and migration proofs.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArithmeticError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { compile, hash, same, requireThat } from "./load.mjs";
import { model } from "./solver-values.mjs";

const sets = {
  common: ["(and oldAccepts newAccepts)", true, true],
  lost: ["(and oldAccepts (not newAccepts))", true, false],
  added: ["(and (not oldAccepts) newAccepts)", false, true],
};

function invoke(command, args, input, timeout = 15000) {
  const r = spawnSync(command, args, { input, timeout, encoding: "utf8", maxBuffer: 16 << 20 });
  if (r.error) throw r.error;
  requireThat(r.status === 0 && !r.stderr.trim(), r.stderr.trim() || command + " failed");
  return r.stdout.trim();
}

function admission(check) {
  try { check(); }
  catch (error) {
    if (!(error instanceof ArithmeticError || error instanceof RefinementError || error instanceof ProtocolError)) throw error;
    return { accepted: false, error: error.name, message: error.message };
  }
  return { accepted: true };
}

class Disagreement extends Error {}
function replay(program, { name, events }, value, expected) {
  const test = program.bindings["assert" + name];
  requireThat(typeof test === "function", "Missing generated validator " + name);
  const result = admission(() => requireThat(test(value) === value, "Validator changed its input"));
  if (result.accepted !== expected) throw new Disagreement("Solver and generated validator differ for " + name);
  for (const kind of events) {
    const event = admission(() => program.machine.protocol.event({ kind, payload: value }));
    if (event.accepted !== expected) throw new Disagreement("Solver and protocol differ for " + kind);
  }
  return result;
}

function prove({ name, events, query, reason }, programs, index, dir, solve) {
  const row = { name, events, status: "unverified" };
  try {
    requireThat(query, reason ?? "Missing validator check");
    requireThat(query.variables.length === 1 && query.variables[0].id === "x0" &&
      query.variables[0].field === "value", "Unexpected validator input");
    row.base = query.base;
    const checks = Object.values(sets).map(([test]) => "(push 1)\n(assert " + test + ")\n(check-sat)\n(pop 1)\n");
    const script = query.smt + checks.join("");
    row.digest = hash(script);
    if (dir) {
      row.file = "validator-" + (index + 1) + ".smt2";
      writeFileSync(join(dir, row.file), script, { flag: "wx" });
    }
    const answers = solve(script).split(/\r?\n/);
    requireThat(answers.length === checks.length && answers.every(a => a === "sat" || a === "unsat"),
      "Incomplete validator result");
    row.answers = Object.fromEntries(Object.keys(sets).map((name, i) => [name, answers[i]]));
    for (const [key, [test, before, after]] of Object.entries(sets)) {
      if (row.answers[key] === "unsat") continue;
      const found = solve(query.smt + "(assert " + test + ")\n(check-sat)\n(get-value (x0))\n");
      requireThat(found.startsWith("sat\n"), "Solver did not repeat a witness");
      const { value } = model(query, found.slice(4));
      row[key] = { value,
        before: replay(programs[0], row, value, before),
        after: replay(programs[1], row, value, after),
      };
    }
    // Never promote a vacuous implication over an empty baseline.
    requireThat(row.common || row.lost, "No value passed the previous validator");
    row.status = row.lost ? "loss" : row.added ? "extended" : "equal";
  } catch (error) {
    if (error instanceof Disagreement) row.status = "disagreement";
    row.reason = error.message;
  }
  return row;
}

async function builds(compiler, files, evidence, plan) {
  return Promise.all(files.map(async (file, index) => {
    const side = index ? "current" : "previous", key = index ? "after" : "before";
    const built = await compile(compiler, file);
    const expected = [hash(plan[key]), evidence.proof?.[key]?.digest,
      evidence[side + "Induction"]?.digest, evidence[side + "Executions"]?.program?.digest];
    requireThat(expected.every(x => x === undefined || built.digest === x), "Build changed during validator comparison");
    const entries = Object.entries(built.bindings).filter(([k, v]) => k.endsWith("Machine") && v?.protocol);
    requireThat(entries.length === 1 && entries[0][1].version === plan.versions[index], "Unmatched generated program");
    return { ...built, machine: entries[0][1] };
  }));
}

export async function validatorEvidence(compiler, files, evidence, out) {
  const c = evidence.compatibility;
  if (!c?.diagnostics?.some(d => d.code === "E0417")) return;
  const report = {
    status: "unverified", roots: [], checks: [],
    scope: "Acceptance of primitive values by changed, retained type validators. A trap denies admission.",
    limits: [
      "Trusts the checked scalar lowering and Z3. Models replay on both generated type assertions and direct caller or reply channels.",
      "No claim about whole records, reachable histories, executable enforcement rules, saved instances or migration behavior.",
    ],
  };
  try {
    requireThat(c.status === "unverified" && c.diagnostics.every(d => d.code === "E0417") &&
      same(files, [c.previous, c.candidate]), "Expected an isolated validator comparison");
    const plan = JSON.parse(invoke(compiler, ["__validator-plan", ...files]));
    const diagnoses = c.diagnostics.map(({ code, line, message }) => ({ code, line, message }));
    requireThat(same(plan.versions, c.versions) && same(plan.diagnostics, diagnoses) &&
      plan.roots.length === diagnoses.length && plan.roots.every((r, i) => r.line === diagnoses[i].line),
      "Validator sites changed after compatibility checking");
    report.roots = plan.roots;
    const names = [...new Set(plan.roots.flatMap(r => r.aliases))].sort();
    requireThat(names.length && same(names, plan.checks.map(q => q.name).sort()), "Incomplete validator set or more than 16 validators");
    const programs = await builds(compiler, files, evidence, plan);
    report.digests = programs.map(p => p.digest);
    const dir = out && join(out, "validators");
    if (dir) mkdirSync(dir);
    const deadline = performance.now() + 10000;
    const solve = script => {
      requireThat(performance.now() < deadline, "Validator solver budget exhausted");
      report.solver ??= invoke("z3", ["--version"], undefined, 3000);
      return invoke("z3", ["-in", "-smt2", "-T:2"], script, 3000);
    };
    report.checks = plan.checks.map((check, i) => prove(check, programs, i, dir, solve));
    if (report.checks.some(r => r.status === "disagreement")) report.status = "disagreement";
    else if (report.roots.some(r => !r.covered)) report.error = "A changed dependency falls outside the scalar validators";
    else if (report.checks.every(r => r.status !== "unverified")) {
      report.status = report.checks.some(r => r.lost) ? "loss" : report.checks.some(r => r.added) ? "extended" : "equal";
    }
  } catch (error) { report.error = error.message; }
  return report;
}

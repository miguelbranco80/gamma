// Which parts of the worker's cooperation contract are needed for Settles?
// Hold the entire transition system fixed and only remove fairness clauses.
// A passing subset implies every stronger set. A failing set supplies a
// counterexample for every weaker set, including the empty set.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTlc, tlcSummary } from "../../../../compiler/tlc.mjs";

const groups = ["Drive", "Notify", "Restart", "TimerDue", "Stabilize", "LeaseDue", "Reply"];
const all = (1 << groups.length) - 1;
const names = mask => groups.filter((_, i) => mask & (1 << i));
const subset = (a, b) => (a & b) === a;

function clauses(mask) {
  return names(mask).map(name => {
    const indexed = name === "LeaseDue" || name === "Reply";
    const action = indexed ? name + "(op)" : name;
    return "  /\\ (" + (indexed ? "\\A op \\in Ops : " : "") + "WF_allVars(" + action + "))";
  });
}

function trial(dest, jar, mask, size) {
  const file = "Fair" + mask;
  const source = ["---- MODULE " + file + " ----", "EXTENDS Managed",
    "Trial ==", "  /\\ Start /\\ [][Run]_allVars", ...clauses(mask), "====", ""];
  writeFileSync(join(dest, file + ".tla"), source.join("\n"));
  writeFileSync(join(dest, file + ".cfg"),
    'SPECIFICATION Trial\nCHECK_DEADLOCK FALSE\nCONSTANT Mode = "normal"\nPROPERTY Settles\n');
  const run = runTlc(["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-cleanup", file + ".tla"],
    { cwd: dest, encoding: "utf8", timeout: 90000 });
  assert.ifError(run.error);
  const log = run.stdout + run.stderr;
  writeFileSync(join(dest, file + ".log"), log);
  const { states, success } = tlcSummary(log, run.status);
  assert.equal(states, size, log);
  if (!success) {
    assert.ok(run.status !== 0, log);
    assert.match(log, /Temporal (properties were|property Settles was) violated/, log);
    assert.match(log, /Stuttering|Back to state/i, log);
    assert.match(log, /\/\\ state = "/, log);
  }
  return { mask, keep: names(mask), result: success ? "bounded" : "temporal", states };
}

export function fairness(dir, name, jar, size) {
  const source = readFileSync(join(dir, "Managed.tla"), "utf8");
  const contract = source.split("\nCooperate ==\n")[1].split("\nManagedSpec ==")[0];
  assert.deepEqual([...contract.matchAll(/WF_allVars\((\w+)/g)].map(m => m[1]), groups);
  const dest = join(dir, "cooperation");
  mkdirSync(dest);
  for (const file of ["Managed.tla", name + ".tla"])
    writeFileSync(join(dest, file), readFileSync(join(dir, file)));
  const trials = [];
  function classify(mask) {
    const stronger = trials.find(t => t.result === "temporal" && subset(mask, t.mask));
    const weaker = trials.find(t => t.result === "bounded" && subset(t.mask, mask));
    assert.ok(!(stronger && weaker));
    if (stronger || weaker) return !!weaker;
    const row = trial(dest, jar, mask, size);
    trials.push(row);
    return row.result === "bounded";
  }
  assert.ok(classify(all));
  // Check every single removal explicitly. Then visit remaining candidates
  // in increasing size to find every inclusion-minimal sufficient set.
  for (let i = 0; i < groups.length; i++) classify(all ^ (1 << i));
  const masks = Array.from({ length: all + 1 }, (_, i) => i).sort((a, b) => names(a).length - names(b).length);
  const pass = masks.filter(classify);
  const minimal = pass.filter(m => !pass.some(p => p !== m && subset(p, m)));
  const fail = masks.filter(m => !pass.includes(m));
  const maximal = fail.filter(m => !fail.some(p => p !== m && subset(m, p)));
  for (const mask of [...minimal, ...maximal]) assert.ok(trials.some(t => t.mask === mask));
  const report = { property: "Settles", groups, minimal: minimal.map(names), maximal: maximal.map(names),
    passing: pass.length, failing: fail.length, trials };
  writeFileSync(join(dest, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(name, trials.length, "fairness runs, sufficient subsets", pass.length, JSON.stringify(report.minimal));
  return report;
}

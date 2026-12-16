// Consume a completed bounds/corpus.mjs run. Reconstruct the claim
// from the reported cases, independently of the search and minimization.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

assert.equal(process.argv.length,3,"usage: node absence-corpus.mjs BOUNDS_DIRECTORY");
const read = (...parts) => readFileSync(join(process.argv[2],...parts),"utf8");
const rows = JSON.parse(read("report.json")).rows;
const totals = { programs:0, open:0, conditional:0, cases:0, one:0, two:0, protocol:0, comparisons:0 };
assert.equal(rows.length,22);

for (const { archive, observations } of rows) {
  const p = JSON.parse(read(archive,"induction.json"));
  const r = p.ranking;
  assert.equal(r.absenceGap,undefined);
  if (r.sufficient && r.sufficient !== "service") continue;
  const { level,cases } = r.absence;
  assert.ok(["control","rank","sequence","protocol","callers"].includes(level));
  const script = read(archive,r.proof.file);
  assert.equal(createHash("sha256").update(script).digest("hex"),r.proof.digest);
  assert.equal(r.proof.requires,p.proof.digest);
  const header = script.slice(0,script.indexOf("; Can any scalar"));
  assert.ok(header.length && !header.includes("(check-sat)"));
  const any = ids => ids.length ? "(or " + ids.map(id => "again_" + id).join(" ") + ")" : "false";
  const clauses = cases.map(c => {
    const paths = r.steps.filter(e => e.from === c.from && e.event.startsWith(c.operation + "::"));
    assert.ok(paths.length);
    for (const a of c.answers) {
      const routes = paths.filter(e => e.event === a.event).map(e => e.id);
      for (const id of a.compatible) assert.ok(routes.includes(id));
      if (!a.when.length) assert.deepEqual(a.compatible,routes);
    }
    if (c.budget?.replyCredit) totals.protocol++;
    else if (c.budget?.upper === 1) totals.one++;
    else if (c.budget?.upper === 2) totals.two++;
    const present = any(paths.map(e => e.id)), wanted = any(c.answers.flatMap(a => a.compatible));
    return "(not (and " + present + " (not " + wanted + ")))";
  });
  // Recheck the original proof including scalar exclusions and count
  // bounds. Then ask whether the graph alone admits a run violating the
  // reported conclusion, first intact, then omitting each alternative.
  let input = script + "\n(reset)\n" + header + "(assert " + level + ")\n";
  for (let skip = -1; skip < cases.length; skip++) {
    input += "(push 1)\n";
    for (const [i,clause] of clauses.entries()) if (i !== skip) input += "(assert " + clause + ")\n";
    input += "(check-sat)\n(pop 1)\n";
  }
  const run = spawnSync("z3",["-in","-smt2","-T:12"],{input, encoding:"utf8"});
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(run.stdout.trim().split(/\s+/), ["unsat","unsat",...cases.map(() => "sat")],archive);
  totals.programs++;
  totals[r.status]++;
  totals.cases += cases.length;
  totals.comparisons += observations.budgets;
}
const { comparisons, ...proofs } = totals;
assert.ok(comparisons > 0);
assert.deepEqual(proofs,{ programs:13, open:6, conditional:7, cases:24, one:18, two:2, protocol:2 });
console.log(totals);

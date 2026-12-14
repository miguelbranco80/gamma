import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { approvals, attempts, examples } from "./cases.mjs";
import { gamma, subjects } from "./programs.mjs";
import { install, writer } from "./recipient.mjs";

const here = import.meta.dirname;
const local = resolve(here, "../../tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "gamma-recipient-"));
if (process.argv[2]) mkdirSync(out);
const save = (name, data) => writeFileSync(join(out, name), data);
const json = data => JSON.stringify(data, null, 2) + "\n";

function observe(requests, connect) {
  const db = new DatabaseSync(":memory:");
  try {
    install(db, approvals);
    const post = connect(db);
    let last = null;
    for (const req of requests) last = post(req.operation, req.body);
    if (last !== null) assert.match(last, /^receipt-[1-9][0-9]*$/);
    const entries = db.prepare("SELECT operation, body FROM entries ORDER BY serial").all()
      .map(row => ({ operation: row.operation, body: JSON.parse(row.body) }));
    return { requests, entries, receipt: last === null ? null : Number(last.slice(8)) };
  } finally { db.close(); }
}

function check(name, source, theorems) {
  assert.doesNotMatch(source, /\b(sorry|admit|axiom|native_decide|unsafe|assume)\b/);
  save(name + ".lean", source);
  const result = spawnSync(lean, ["-DwarningAsError=true", name + ".lean"], { cwd: out, encoding: "utf8", timeout: 90000 });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  save(name + ".log", output);
  assert.equal(result.status, 0, output.slice(0, 1200));
  const lines = output.trim().split("\n");
  assert.equal(lines.length, theorems.length);
  return theorems.map((goal, i) => {
    const line = lines[i];
    if (line === "'" + goal + "' does not depend on any axioms") return { goal, axioms: [] };
    const match = line.match(/^'([^']+)' depends on axioms: \[([^\]]+)\]$/);
    assert.equal(match?.[1], goal, line);
    const axioms = match[2].split(", ");
    assert.ok(axioms.every(a => ["propext", "Quot.sound"].includes(a)), line);
    return { goal, axioms };
  });
}

try {
  const tool = spawnSync(lean, ["--version"], { encoding: "utf8" });
  assert.ifError(tool.error);
  const version = tool.stdout.trim();
  assert.match(version ?? "", /version 4\.22\.0\b/);
  const proof = readFileSync(join(here, "Recipient.lean.in"), "utf8");
  save("main.gamma", subjects.guarded);
  const projection = gamma(out, ["lean", "main.gamma", "--enforce", "Bank.pay"]);
  save("Predicate.lean", projection);
  const cases = [...attempts()].map(r => observe(r, writer));
  assert.equal(cases.length, 259);
  save("cases.json", json(cases));
  // Change only receipt lookup. The committed entries must stay
  // identical, even when the recipient returns an unrelated receipt.
  const sql = readFileSync(join(here, "recipient.mjs"), "utf8");
  const query = "SELECT serial FROM entries WHERE operation = ? AND body = ?";
  assert.equal(sql.split(query).length, 2);
  save("loose.mjs", sql.replace(query, query.replace("body = ?", "? IS NOT NULL")));
  const loose = await import(join(out, "loose.mjs"));
  const stale = [];
  for (const c of cases) {
    const changed = observe(c.requests, loose.writer);
    assert.deepEqual(changed.entries, c.entries);
    if (changed.receipt !== c.receipt) {
      assert.equal(c.receipt, null);
      stale.push(changed);
    }
  }
  assert.equal(stale.length, 36);
  save("stale.json", json(stale));
  const proofs = check("Recipient", projection + "\n" + proof + examples(cases, stale),
    ["payment_exact", "wrong_context", "authorized", "outcome"]);

  // Executable negative controls. Each must exhibit the *specific*
  // bad result, so failure to compile cannot count as finding the error.
  save("weak.gamma", subjects.guarded.replace("sent == id &&", "sent == sent &&"));
  const weak = gamma(out, ["lean", "weak.gamma", "--enforce", "Bank.pay"]);
  const controls = check("Weak", weak + `
theorem wrong_id : Gamma.permits "case-1" 4200 "other" 4200 := by
  simp [Gamma.permits]
#print axioms wrong_id
`, ["wrong_id"]);
  const replay = proof.slice(0, proof.indexOf("def Exact")).replace(" ∧ e.1 ∉ rows.map Prod.fst", "");
  controls.push(...check("Replay", projection + "\n" + replay + `
theorem double_write :
    let r : Entry := ("A", "case-1", 4200)
    run (fun _ => some ("case-1", 4200)) [r, r] = [r, r] := by decide
#print axioms double_write
`, ["double_write"]));
  const report = { version, proofs, controls, histories: cases.length, stale: stale.length };
  save("report.json", json(report));
  console.log(json(report));
} finally {
  if (!process.argv[2]) rmSync(out, { recursive: true, force: true });
}

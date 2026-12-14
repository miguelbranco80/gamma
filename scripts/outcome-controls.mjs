// Each control changes a private copy of a previously accepted archive.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { outcomeEvidence } from "./outcome-evidence.mjs";

export function outcomeControls(source) {
  let rejected = 0;
  function control(label, change) {
    const dir = mkdtempSync(join(tmpdir(), "gamma-archive-"));
    try {
      cpSync(source, dir, { recursive: true });
      function edit(path, transform) {
        const file = join(dir, path + ".json");
        const data = JSON.parse(readFileSync(file, "utf8"));
        transform(data);
        writeFileSync(file, JSON.stringify(data));
      }
      change(edit, dir);
      assert.throws(() => outcomeEvidence(dir), { code: "ERR_ASSERTION" }, label);
      rejected++;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  control("missing history", edit => edit("histories/results", r => delete r.duplicate));
  control("wrong receipt", edit => edit("histories/recovered/evidence", r => r.outcomes[0].receipt = "wrong"));
  control("erased second debit", (_, dir) => {
    const db = new DatabaseSync(join(dir, "histories/duplicate/recipient.sqlite"));
    try { db.exec("DELETE FROM entries WHERE rowid = 2"); } finally { db.close(); }
  });
  control("missing result", edit => edit("histories/keyed-retry/evidence", r => r.outcomes = []));
  control("missing second caller", edit => edit("histories/keyed-jobs/evidence", r => r.outcomes.pop()));
  control("altered orders agree", edit => {
    for (const file of ["orders", "evidence"])
      edit("histories/wrong-id/" + file, r => (r.orders ?? r)[0].body.id = "incorrect");
  });
  control("missing crash row", edit => edit("histories/keyed-pi/at-crash", r => r.entries.pop()));
  control("two blank statements agree", edit => {
    for (const name of ["pair", "swap"])
      edit("histories/" + name + "/statement-only", r => r.statement.entries = []);
  });
  control("missing guard", edit => edit("decisions/wrongGuarded/intro/report", r => r.runtimeOnly = []));
  control("missing policy failure", edit => edit("decisions/repeatFinish/pi/report", r => r.claims = []));
  control("missing witness", edit => edit("decisions/guarded/once/report", r => r.witnesses.pop()));
  control("missing policy", (_, dir) => writeFileSync(join(dir, "decisions/retry/intro/owner.policy"), ""));
  control("unchecked lookup", edit => edit("decisions/results", r => r.wrongLookup.client.failed = null));
  control("unfinished model", (_, dir) => writeFileSync(join(dir, "decisions/payout/intro/tlc.log"), ""));
  control("missing theorem", edit => edit("proof/report", r => r.proofs.pop()));
  control("unaudited assumption", edit => edit("proof/report", r => r.proofs[3].axioms.push("sorryAx")));
  control("wrong SQL witness", edit => edit("proof/stale", r => r[0].receipt = 999));
  control("repeated witness", edit => edit("proof/stale", r => r[2] = r[0]));
  assert.equal(rejected, 18);
  return rejected;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  assert.equal(process.argv.length, 3, "Usage: node scripts/outcome-controls.mjs OUTCOMES_DIR");
  const dir = resolve(process.argv[2]);
  console.log(outcomeEvidence(dir));
  console.log("Rejected", outcomeControls(dir), "altered archives");
}

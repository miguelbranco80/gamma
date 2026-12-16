// Exhaustively compare 4^3 timer tables against a plain walk and the
// actual generated machine in SQLite. Reaching the same integer again
// detects a control cycle, without claiming a clock can tick forever.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

export function source(table, inline = false) {
  const step = i => table[i] === 3 ? "enter Done" : "enter Waiting(" + table[i] + ")";
  const stop = ["n == 0", "n == 1", "n >= 2"].filter((_,i) => table[i] === 3).join(" || ") || "false";
  const next = "if n == 0 { " + table[0] + " } else { if n == 1 { " + table[1] + " } else { " + table[2] + " } }";
  const decision = inline
    ? "if " + stop + " { enter Done } else { let next = " + next + " enter Waiting(next) }"
    : "if n == 0 { " + step(0) + " } else { if n == 1 { " + step(1) + " } else { " + step(2) + " } }";
  return `module Tiny
version 1
states v1 { Waiting(Nat) terminal Done }
machine Tiny {
  init() => enter Waiting(0)
  state Waiting(n) after 1ms => Tick {
    on Tick => ` + decision + `
  }
}`;
}

function walk(machine, table) {
  let now = 0;
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "matrix", nowMs: () => now });
  try {
    db.createInstance(machine, "tiny", {});
    const seen = new Set();
    let value = 0;
    while (value !== 3 && !seen.has(value)) {
      seen.add(value);
      const [{ timerId }] = db.findDueTimers("tiny", ++now);
      const { state } = db.dispatchEvent(machine, "tiny", { kind: "Tick", timerId });
      value = table[value];
      assert.deepEqual(state, value === 3 ? { tag: "Done" } : { tag: "Waiting", value });
    }
    assert.equal(db.findDueTimers("tiny", ++now).length, Number(value !== 3));
    return value === 3;
  } finally { db.close(); }
}

async function matrix(dir, inline) {
  const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
  const file = join(dir, "tiny.gamma");
  const counts = { control: 0, rank: 0, sequence: 0, cycles: 0 };
  for (let i = 0; i < 64; i++) {
    const table = [i & 3, (i >> 2) & 3, i >> 4];
    writeFileSync(file, source(table, inline));
    const p = sourceFacts(gamma, file);
    assert.equal(p.status, "proved", p.error);
    const r = p.ranking;
    const { bindings: { tinyMachine } } = await compile(gamma, file);
    const done = walk(tinyMachine, table);
    assert.equal(r.status, done ? "proved" : "open", JSON.stringify({ table, r }));
    counts[done ? r.sufficient : "cycles"]++;
  }
  assert.deepEqual(counts, { control: 16, rank: 7, sequence: 3, cycles: 38 });
  console.log(inline ? "inline choice" : "separate transitions", counts);
}

if (resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-ranking-matrix-"));
  try { await matrix(dir, false); await matrix(dir, true); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

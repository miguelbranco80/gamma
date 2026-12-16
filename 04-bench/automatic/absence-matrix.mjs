// Compare source conclusions with concrete finite-state machines.
// One request is always outstanding until the machine stops. Replies
// have no fields. Every offered reply therefore gives a real successor.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const states = ["Cold","Warm","Finished"];
const answers = ["Up","Down","TimedOut"];
const event = a => "Gauge.read::" + answers[a];
const code = (q,a) => 1 << (3*q+a);
const goes = (table,q,a) => a === 2 ? q : table[2*q+a];
const step = tag => tag === "Finished" ? "enter Finished" : "{ send Gauge.read(timeout: 1s) enter " + tag + " }";

function source(table) {
  const body = [0,1].map(q => {
    const lines = answers.map((_,a) => "on " + event(a) + " => " + step(states[goes(table,q,a)]));
    return "state " + states[q] + " {\n" + lines.join("\n") + "\n}";
  });
  return `module Survey
version 1
external Gauge { send readonly read(timeout: Duration) -> Up | Down | TimedOut }
states v1 { Cold Warm terminal Finished }
machine Survey uses Gauge {
  init() => ` + step("Cold") + "\n" + body.join("\n") + "\n}";
}

// Any repeated walk can be formed by following real response edges.
// Retain all answer sets on closed walks, including walks made of
// several cycles. A union of cycles may meet more response obligations
// than each separate cycle.
function walks(table) {
  const found = new Set();
  for (const root of [0,1]) {
    if (root && !table.slice(0,2).includes(1)) continue;
    const pending = new Set([root]);
    for (const node of pending) {
      const q = node & 1, past = node >> 1;
      for (let a=0; a<3; a++) {
        const next = goes(table,q,a);
        if (next === 2) continue;
        const mask = past | code(q,a);
        if (next === root) found.add(mask);
        pending.add((mask << 1) | next);
      }
    }
  }
  return [...found];
}

function check(table, r, totals) {
  const loops = walks(table), cases = r.absence?.cases ?? [];
  totals.walks += loops.length;
  const missing = (mask,c) => {
    const q = states.indexOf(c.from);
    return (mask & (7 << (3*q))) && !c.answers.some(a => mask & code(q,answers.indexOf(a.event.split("::")[1])));
  };
  const covers = rows => loops.every(mask => rows.some(c => missing(mask,c)));
  const complete = loops.some(mask => [0,1].every(q => {
    const bits = (mask >> (3*q)) & 7;
    return !bits || (bits & 3) === 3;
  }));
  if (cases.length) {
    assert.equal(complete, false);
    assert.ok(covers(cases), JSON.stringify({ table, cases }));
    totals.explained++;
    // An independent counterexample to dropping a necessary alternative.
    for (const c of cases) {
      if (!covers(cases.filter(x => x !== c))) totals.necessary++;
      if (!c.budget) continue;
      const seen = new Set([0]);
      for (const key of seen) {
        const q = key & 1, count = key >> 1;
        for (let a=0; a<3; a++) {
          const next = goes(table,q,a);
          const n = count + Number(c.from === states[q] && c.answers.some(x => x.event === event(a)));
          assert.ok(n <= c.budget.upper, JSON.stringify({ table, c }));
          if (next !== 2) seen.add((n << 1) | next);
        }
      }
      totals.bounded++;
    }
  } else if (complete) totals.noSuchCut++;
  else totals.missed++;
}

const dir = mkdtempSync(join(tmpdir(), "gamma-absence-"));
const totals = { walks:0, explained:0, noSuchCut:0, missed:0, necessary:0, bounded:0 };
try {
  const file = join(dir,"app.gamma");
  for (let n=0; n<81; n++) {
    const table = Array.from({ length:4 }, (_,i) => Math.floor(n / 3**i) % 3);
    writeFileSync(file,source(table));
    const p = sourceFacts(gamma,file);
    assert.equal(p.status, "proved", p.error);
    assert.ok(["open","conditional"].includes(p.ranking.status), p.ranking.error);
    check(table,p.ranking,totals);
  }
  assert.deepEqual(totals,{ walks:646, explained:58, noSuchCut:23, missed:0, necessary:89, bounded:73 });
  console.log(totals);
} finally { rmSync(dir,{ recursive:true, force:true }); }

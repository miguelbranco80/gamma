// Validate the proposed lower bounds without the propagation search.
// Exhaustively enumerate possible sets of delivery assumptions on the
// small corpus and independently minimize by removing one name at a time.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { program } from "../../compiler/bin/model/compare.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { liveCertificate } from "../../compiler/bin/model/live-work.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";

assert.equal(process.argv.length,3,"usage: node live-work-corpus.mjs BOUNDS_DIRECTORY");
const root = resolve(process.argv[2]);
const gamma = process.env.GAMMA ?? resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read = (...parts) => JSON.parse(readFileSync(join(root,...parts),"utf8"));
const totals = { terminal:0, caller:0, open:0, rows:0, checked:0, alternatives:0, snapshots:0 };
const norm = sets => sets.map(s => [...s].sort().join("|")).sort();

for (const { file,archive,ranking } of read("report.json").rows) {
  const { liveWork:proof,explored } = read(archive,"executions.json");
  assert.equal(proof.status,"proved",proof.error);
  const src = join(root,file);
  const p = await program(gamma,src);
  const plan = inductionPlan(gamma,src,proof.digest);
  const script = liveCertificate(p,plan,proof.rows);
  assert.equal(hash(script),proof.proof.digest);
  const waiting = new Set(proof.rows.filter(r => r.live.length === 0).map(r => r.tag));
  assert.deepEqual(new Set(proof.gaps.map(g => g.tag)),waiting);
  for (const g of proof.gaps) {
    assert.ok(g.callers.length);
    for (const c of g.callers) {
      assert.ok(p.machine.inputs.events.has(c) && !p.machine.inputs.timers.has(c));
      assert.ok(Object.hasOwn(p.machine.source.states[g.tag].on,c));
    }
  }
  const groups = proof.rows.filter(r => !waiting.has(r.tag)).map(r => r.live);
  const all = [...new Set(groups.flat())];
  const acceptable = new Set();
  const minimal = [];
  assert.ok(all.length <= 14);
  for (let mask=0; mask<2**all.length; mask++) {
    totals.checked++;
    const names = all.filter((_,i) => mask & (1<<i));
    if (!groups.every(r => r.some(t => names.includes(t)))) continue;
    acceptable.add(mask);
    if (all.every((_,i) => !(mask & (1<<i)) || !acceptable.has(mask ^ (1<<i)))) minimal.push(names);
  }
  assert.equal(proof.delivery.complete,true);
  assert.deepEqual(norm(proof.delivery.choices),norm(minimal));
  totals.alternatives += minimal.length;
  totals.rows += proof.rows.length;
  totals.snapshots += explored.liveWork;
  if (waiting.size) {
    assert.notEqual(ranking,"open");
    totals.caller++;
  } else if (ranking === "open") totals.open++;
  else totals.terminal++;
}
assert.deepEqual([totals.terminal,totals.caller,totals.open],[10,6,6]);
assert.ok(totals.snapshots > 0);
console.log(totals);

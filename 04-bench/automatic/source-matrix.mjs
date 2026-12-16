// Exhaust every admitted combination for a deliberately tiny family.
// Test only the fallback layer, even for edits refine can already prove.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const root = mkdtempSync(join(tmpdir(), "gamma-source-matrix-"));
const cases = [0,1,2,3];
const weights = ["x + a", "a + x", "x + 2 * a", "x - a"];
const guards = ["w + b == 6", "b + w == 6", "w == b", "w + b >= 6"];
const key = (x,a,b) => [x,a,b].join("/");
async function build(i,weight,test) {
  const file = join(root,"sample-" + i + ".gamma");
  writeFileSync(file,`module Parcel
version 1
type Digit = Int where self >= 0 && self <= 3
event { Load(Digit) Seal(Digit) }
states v1 { Waiting Loaded(Int) terminal Done(Int) }
machine Parcel(x: Digit) {
  init() => enter Waiting
  state Waiting {
    on Load(a) => enter Loaded(${weight})
    ignore Seal
  }
  state Loaded(w) {
    ignore Load
    on Seal(b) => { if ${test} { enter Done(w) } else { enter Done(0) } }
  }
}`);
  const { bindings:{ parcelMachine:m } } = await compile(gamma,file);
  const proof = sourceFacts(gamma,file);
  assert.equal(proof.status,"proved",proof.error);
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"enumerate", nowMs:() => 0 });
  const outcomes = new Map();
  try {
    for (const x of cases) for (const a of cases) for (const b of cases) {
      const id = key(x,a,b);
      db.createInstance(m,id,{ x });
      db.dispatchEvent(m,id,{ kind:"Load",payload:a });
      db.dispatchEvent(m,id,{ kind:"Seal",payload:b });
      const state = db.getState(id).state;
      assert.equal(state.tag,"Done");
      outcomes.set(id,state.value);
    }
  } finally { db.close(); }
  return { file, proof, outcomes };
}

try {
  const versions = [];
  for (const w of weights) for (const t of guards) versions.push(await build(versions.length,w,t));
  const tally = { programs:versions.length, histories:versions.length * cases.length ** 3, pairs:0, same:0, different:0, detected:0 };
  for (const [i,p] of versions.entries()) for (const q of versions.slice(i+1)) {
    const expected = [...p.outcomes.keys()].filter(k => p.outcomes.get(k) !== q.outcomes.get(k));
    const evidence = { compatibility:{status:"compatible"},proof:{status:"unverified"},
      previousInduction:p.proof, currentInduction:q.proof };
    const r = await sourcePair(gamma,[p.file,q.file],evidence);
    assert.ok(!r.error,r.error);
    tally.pairs++;
    if (expected.length) tally.different++;
    else tally.same++;
    if (!r.change) continue;
    const [{init},a,b] = r.change.inputs;
    assert.deepEqual([a.event.kind,b.event.kind],["Load","Seal"]);
    const id = key(init.x,a.event.payload,b.event.payload);
    assert.ok(expected.includes(id),p.file + " → " + q.file + " " + id);
    assert.deepEqual([r.change.before,r.change.after],[p.outcomes.get(id),q.outcomes.get(id)]);
    tally.detected++;
  }
  console.log(tally);
  assert.equal(tally.pairs,120);
  assert.ok(tally.same && tally.different);
  assert.equal(tally.detected,tally.different);
} finally { rmSync(root,{ recursive:true,force:true }); }

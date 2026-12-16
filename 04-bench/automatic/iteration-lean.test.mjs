import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hash } from "../../compiler/bin/model/load.mjs";
import { replayLoop } from "../../compiler/bin/model/recurrence.mjs";
import { corpus, invoke } from "./bare.mjs";
import { capture, prove } from "./iteration-lean.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const root = resolve(import.meta.dirname,"../..");
const files = ["exp4-payments/payout","exp4-payments/payout-v2","exp4-payments/writer",
  "exp5-publish/indexer","exp6-first-use/files/main","exp6-first-use/print/main"];

test("Lean checks the six recorded cycles with and without owner rules",async t => {
  const out = mkdtempSync(join(tmpdir(),"gamma-cycle-"));
  t.after(()=>rmSync(out,{ recursive:true,force:true }));
  const stripped = join(out,"stripped"), cases = [];
  corpus(stripped);
  for (const name of files) {
    const file = "04-bench/" + name + ".gamma";
    const guide = JSON.parse(invoke(stripped,gamma,["verify",file,"--automatic","--json"]).stdout);
    for (const base of [root,stripped]) {
      const path = join(base,file);
      const r = await replayLoop(gamma,path,guide);
      assert.equal(r.iteration?.status,"proved",r.iteration?.reason ?? r.reason);
      const data = await capture(path,r.iteration.proof);
      assert.equal(data.rows.length,r.period);
      const turns = data.rows.map(e=>data.dictionary[e.answer][0]);
      assert.deepEqual(turns,r.trace.slice(r.start+1,r.start+1+r.period).map(e=>e.event));
      cases.push(data);
    }
  }
  const dest = join(out,"proof");
  const report = prove(dest,cases);
  assert.equal(report.theorems.length,12);
  assert.deepEqual(report.axioms,[]);
  assert.equal(hash(readFileSync(join(dest,"tables.json"))),report.tables);
  assert.equal(hash(readFileSync(join(dest,"Iteration.lean"))),report.source);
  const two = cases[6];
  const [a,b] = two.rows;
  assert.equal(two.dictionary[a.input][0].tag,"Reading");
  assert.equal(two.dictionary[b.input][0].tag,"Applying");
  assert.equal(a.output,b.input);
  assert.equal(b.output,a.input);

  // Bypass the JS cycle check. The theorem must reject every altered
  // transition on its own, including a stale token with equal live data.
  const mutants = [
    {output:b.input}, {issued:"incoming"}, {issued:"literal"}, {issued:"clock"},
    {allocations:2}, {requests:2}, {extra:1}, {readsId:true}, {readsClock:true}, {cancels:true},
  ];
  for (const [i,mutation] of mutants.entries()) {
    const invalid = { ...two,rows:[a,{...b,...mutation}] };
    const dir = join(out,"bad-"+i);
    assert.throws(()=>prove(dir,[invalid]),/Lean rejected a cycle/);
    assert.match(readFileSync(join(dir,"lean.log"),"utf8"),/closedFrom 0 word0 = some 0/);
    assert.equal(existsSync(join(dir,"report.json")),false);
  }
});

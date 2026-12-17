// Check all 17 frozen applications and compare the labelled control edges
// of the original and the Boolean rewrite, keeping duplicate edges.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { graph, readArchive } from "../automatic/bounds/archive.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const cases = resolve(process.argv[2]), archives = resolve(process.argv[3]);
const freeze = readFileSync(resolve(import.meta.dirname,"freeze.json"));
assert.equal(hash(freeze),"9340cfd1991d91a1685be1f79deb3d2bc434a73da4c6133892610113b40fa500");
mkdirSync(archives);
const scores = {}, projections = {};
for (const [name,example] of Object.entries(JSON.parse(freeze).applications)) {
  const file = resolve(cases,name,"main.gamma"), out = resolve(archives,name);
  assert.equal(hash(readFileSync(file)),example.sha256);
  execFileSync(gamma,["verify",file,"--out",out,"--automatic"]);
  const archive = readArchive(out), g = graph(archive);
  const { inputCoverage:c, automatic:r } = archive.report;
  const bounds = Object.fromEntries(r.requests.map(x=>[x.operation,x.maxSends]));
  assert.equal(bounds["Lab.test"],2);
  const repeats = name==="R07";
  assert.equal(r.fairActiveLoop!==null,repeats);
  assert.equal(bounds["Yard.reserve"],repeats ? null : 1);
  const v = await crosscheck(gamma,file,out);
  assert.equal(v.status,name==="R15" ? "failed" : "sampled",v.error ?? JSON.stringify(v.disagreement));
  if (name==="R15") {
    assert.equal(v.firstFailure.error,"RefinementError");
    assert.match(v.firstFailure.message,/Spaces.+received 0/);
    assert.equal(v.firstFailure.replayed,true);
  }
  const { decisions,savedSlots,failed } = v.explored;
  scores[name] = {states:c.states,edges:c.edges,inputs:c.inputs,open:c.openGuards.length,
    lab:bounds["Lab.test"],yard:bounds["Yard.reserve"],decisions,constructors:savedSlots?.constructors??0,failed};
  if (name==="base" || name==="R16") {
    function identity(i) {
      const v=g.vertices[i];
      if (v.tag!=="Sampling") return v.tag;
      const phase = name==="base" ? v.slots.slot_payload : v.bits.value ? "Last" : "First";
      assert(["First","Last"].includes(phase));
      return "Sampling "+phase;
    }
    projections[name]=g.edges.map(e=>JSON.stringify([identity(e.src),e.event,e.sends,identity(e.dst)])).sort();
  }
}
assert.equal(projections.base.length,22);
assert.deepEqual(projections.base,projections.R16);
writeFileSync(resolve(archives,"scores.json"),JSON.stringify(scores,null,2)+"\n");
console.table(scores);

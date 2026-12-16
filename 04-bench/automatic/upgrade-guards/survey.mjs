// Compare each stripped program with its owner-supplied rules restored.
// Endpoints are independent of the application's declared state invariants.
import assert from "node:assert/strict";
import { mkdirSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { corpus } from "../bare.mjs";
import { compareGuards } from "../../../compiler/bin/model/guard-review.mjs";

assert.equal(process.argv.length,3,"Pass a fresh output directory");
const root=resolve(import.meta.dirname,"../../.."), compiler=join(root,"compiler/bin/gamma");
const out=resolve(process.argv[2]), programs=join(out,"programs");
mkdirSync(out);
const totals={programs:0,checks:0,unknownAdmission:0,loss:0,proved:0,open:0,unverified:0,reproduced:0,histories:0}, rows=[];
for (const {file,executable} of corpus(programs)) if (executable) {
  const dir=join(out,"case-"+totals.programs++);
  mkdirSync(dir);
  // Both sides are the same machine and version. Only owner rules differ.
  const e={compatibility:{status:"compatible"}};
  await compareGuards(compiler,[join(programs,file),resolve(root,file)],e,dir);
  writeFileSync(join(dir,"evidence.json"),JSON.stringify(e,null,2)+"\n");
  const raw=e.guardAdmission;
  if (!raw) continue;
  assert.notEqual(raw.status,"disagreement",file);
  totals.checks+=raw.checks.length;
  totals.unknownAdmission+=raw.checks.filter(c=>c.status==="unverified").length;
  const lost=raw.checks.filter(c=>c.status==="loss");
  if (!lost.length) {
    if (raw.status==="unverified") console.log(file,raw.status,raw.error??raw.checks[0]?.reason);
    continue;
  }
  assert.equal(e.guardProvenance?.status,"analyzed",file);
  assert.equal(e.guardProvenance.checks.length,lost.length,file);
  totals.loss+=lost.length;
  for (const c of e.guardProvenance.checks) {
    const histories=e.guardHistories.witnesses.filter(w=>w.operation===c.operation && w.reply===c.reply);
    const route=c.operation+(c.reply ? "::"+c.reply : "");
    assert.ok(["open","preserved","unverified"].includes(c.status));
    if (c.status==="preserved") assert.equal(histories.length,0);
    if (c.assigned) {
      // A feasible equation alone cannot establish that a Writer ran.
      assert.ok(e.guardHistories.assignments?.some(a=>a.command.kind===c.operation),route);
    }
    if (histories.length) {
      assert.deepEqual(histories.map(w=>w.command.status),["Pending","Dispatched"],route);
      assert.ok(histories.every(w=>w.replayed && w.before.accepted && !w.after.accepted),route);
      totals.reproduced++;
    }
    totals[c.status==="preserved" ? "proved" : c.status]++;
    totals.histories+=histories.length;
    const result=histories.length ? "changed" : c.status;
    rows.push({file,route,status:c.status,result,histories:histories.length});
    console.log(file,route,result,histories.length);
  }
}
assert.equal(totals.programs,22);
assert.equal(totals.loss,totals.proved+totals.open+totals.unverified);
totals.unresolved=totals.unknownAdmission+totals.loss-totals.proved-totals.reproduced;
writeFileSync(join(out,"summary.json"),JSON.stringify({totals,rows},null,2)+"\n");
console.log(totals);
assert.equal(totals.checks,28);
assert.equal(totals.loss,totals.checks);
assert.equal(totals.unresolved,0);

// Score pre-existing single-file reports without relying on a verdict
// to tell us which operations actually reached a process boundary.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { variants } from "./warehouse/variants.mjs";

const folder = process.argv[2];
assert.ok(folder,"Supply the results directory from run.mjs single");
const totals = {versions:0,kills:0,interrupted:0,replyGaps:0,programRepeats:[]};
for (const {id,source} of variants) {
  const name = createHash("sha256").update(source).digest("hex").slice(0,8);
  const {report:{evidence:{recovery:r}}} = JSON.parse(readFileSync(join(folder,"single",name+".json")));
  assert.equal(r.status,"sampled",id);
  assert.equal(r.program,"Stocktake");
  assert.equal(r.cases.length,r.crashes);
  totals.versions++;
  totals.kills+=r.crashes;
  if (["before-write","after-write"].every(cut=>r.cases.some(c=>c.cut===cut && c.kind==="Inventory.post")))
    totals.interrupted++;
  const replies = new Set();
  for (const c of r.cases) {
    for (const t of c.prefix) replies.add(t.event);
    for (const o of c.recovery.outcomes) for (const t of o.trace) replies.add(t.event);
  }
  for (const event of ["Accepted","Rejected","TimedOut","UncertainCrash"])
    if (!replies.has("Inventory.post::"+event)) totals.replyGaps++;
  if (r.programRepeats.some(x=>x.operation==="Inventory.post")) totals.programRepeats.push(id);
}
console.log(JSON.stringify(totals));

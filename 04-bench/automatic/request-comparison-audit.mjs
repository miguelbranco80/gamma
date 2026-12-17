// Descriptive inventory. Count numeric operations before selecting any
// exchange, including programs where no matching replay was confirmed.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const files = process.argv.length>2 ? process.argv.slice(2) :
  globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()
    .filter(file=>/^(machine|task) /m.test(readFileSync(file,"utf8")));
assert.ok(files.length && new Set(files).size===files.length,"Pass distinct executable programs");
const totals = {programs:files.length,numeric:0,multiple:0,replayed:0,selected:0,pairs:0,proved:0,calls:0,stores:0};

for (const file of files) {
  const plan = inductionPlan(gamma,file);
  const numeric = new Set();
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends)
    if (Object.entries(s.shape).some(([k,t])=>!k.includes("#") && ["Nat","Int"].includes(t))) numeric.add(s.operation);
  if (numeric.size) totals.numeric++;
  if (numeric.size<2) continue;
  totals.multiple++;
  const result = await exchanges(gamma,file,plan.digest);
  if (!result) continue;
  assert.ok(["analyzed","no-replay"].includes(result.status),file+" "+result.error);
  if (result.rows.some(g=>g.source==="reply" && g.request!==g.operation && numeric.has(g.request) &&
      numeric.has(g.operation) && (g.pairs?.length || g.example))) totals.replayed++;
  const report = result.requestComparisons;
  if (!report) continue;
  assert.equal(report.digest,plan.digest);
  totals.selected++;
  totals.calls+=report.explored.calls;
  totals.stores+=report.explored.replays;
  for (const {request,write,status,rule,reason} of report.rows) {
    totals.pairs++;
    if (status==="proved") totals.proved++;
    console.log(file,request.operation+"."+request.field.slice(5),"→",write.operation+"."+write.field.slice(5),status,rule??reason);
  }
}
console.log(JSON.stringify(totals));

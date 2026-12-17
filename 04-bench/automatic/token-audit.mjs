// Inventory before selecting a comparison. A missing replay is an
// unanswered question even when a relationship holds in the source.
import assert from "node:assert/strict";
import {globSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {exchanges} from "../../compiler/bin/model/exchanges.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const files=process.argv.length>2 ? process.argv.slice(2) :
  globSync(["04-bench/**/*.gamma","compiler/starter/**/*.gamma"]).sort()
    .filter(file=>/^(machine|task) /m.test(readFileSync(file,"utf8")));
assert(files.length && new Set(files).size===files.length);
const totals={files:files.length,nested:0,exchange:0,selected:0,rows:0,open:0,determined:0,varies:0,stores:0};
const writes={programs:0,operations:0,stores:0,noPair:0,within:{},across:{}};
function count(group,status) { group[status]=(group[status]??0)+1; }
for (const file of files) {
  const plan=inductionPlan(gamma,file,undefined,{exchange:true});
  const candidates=new Set();
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends)
    if (s.kind==="write" && Object.keys(s.shape).some(k=>/^sent\.\w+\./.test(k))) candidates.add(s.operation);
  if (!candidates.size) continue;
  totals.nested++;
  const x=await exchanges(gamma,file,plan.digest);
  if (!x) continue;
  assert(["analyzed","no-replay"].includes(x.status),file+" "+x.error);
  totals.exchange++;
  if (x.tokenWrites) {
    const w=x.tokenWrites;
    assert.equal(w.status,"analyzed",file+" "+w.error);
    writes.programs++;
    writes.stores+=w.explored.replays;
    for (const r of w.rows) {
      writes.operations++;
      assert(candidates.has(r.operation));
      if (!r.within && !r.across.length) writes.noPair++;
      if (r.within) count(writes.within,r.within.status);
      for (const a of r.across) count(writes.across,a.status);
      console.log(file,r.operation,"within",r.within?.status??"no pair","across",
        r.across.map(a=>a.field+" "+a.status).join(", ") || "no pair");
    }
  }
  const t=x.tokenPairs;
  if (!t) continue;
  assert.equal(t.status,"analyzed",t.error);
  totals.selected++;
  totals.stores+=t.explored.replays;
  for (const {operation,event,field,status,reason} of t.rows) {
    assert(["varies","determined","open"].includes(status) && candidates.has(operation));
    totals.rows++;
    totals[status]++;
    console.log(file,operation,event,field,status,reason??"");
  }
}
console.log(JSON.stringify({...totals,writes}));

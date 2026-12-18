// Inspect only saved examples. A missing example proves nothing.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {broken,names,failures} from "./casebook.mjs";

const dir=process.argv[2];
assert.ok(dir,"Supply the directory containing the nine full reports");
let hit=0,total=0;
for (const name of names) {
  const file=join(dir,name+"-full","report.json");
  const {evidence}=JSON.parse(readFileSync(file,"utf8"));
  const remote=evidence.remoteRules.rows.flatMap(r=>r.examples??[]);
  const paired=evidence.currentExchanges.rows.flatMap(r=>r.pairs??[]).flatMap(p=>[p.before,p.after]);
  const found=new Map();
  for (const row of [...remote,...paired]) {
    const cmd=[row.request,row.source,row.write].find(c=>c?.kind==="Haulier.collect");
    if (!cmd) continue;
    const [start,...events]=row.inputs;
    assert.equal(start.init.ticket,cmd.payload.ticket);
    const at=events.findIndex(e=>e.event.kind==="Depot.space::Room");
    assert.ok(at>=0);
    const changes=events.slice(0,at).map(({event})=>{
      assert.equal(event.kind,"Revise");
      return event.payload.crates;
    });
    const order=changes.at(-1)??start.init.requested;
    const free=events[at].event.payload;
    const sent=cmd.payload.crates;
    assert.ok([order,free,sent].every(Number.isSafeInteger));
    for (const test of broken(order,free,sent)) {
      assert.ok(failures[name].includes(test),"Unexpected failure on "+name);
      if (!found.has(test)) found.set(test,{start:start.init.requested,changes,free,sent});
    }
  }
  hit+=found.size;
  total+=failures[name].length;
  console.log(name,Object.fromEntries(found));
}
console.log({seenInSamples:hit,distinctViolations:total});

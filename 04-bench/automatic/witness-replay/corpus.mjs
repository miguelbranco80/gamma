// Use public verify, including embedded claims and ordinary companion
// checks. The witness worker receives no owner examples or adapters.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { probe } from "./probe.mjs";

const prefix="04-bench/";
const apps=[
  ["automatic/timing/safe","automatic/timing/board"],
  ["automatic/lanes/race"],
  ["exp2-payout/intro/payout"],
  ["exp2-payout/payout"],
  ["exp4-payments/payout"],
  ["exp5-publish/publish"],
  ["exp5-publish/indexer"],
  ...["appointments","files","print","repairs","rooms"].map(dir=>["exp6-first-use/"+dir+"/main"]),
  ["exp7-pi/proposal"],
];
assert.equal(process.argv.length,3,"usage: node corpus.mjs NEW_DIRECTORY");
const out=resolve(process.argv[2]);
mkdirSync(out);
const totals={ programs:0, witnesses:0, restarts:0, reclaims:0, local:0, results:{} };
for (const [source,owner=source] of apps) {
  const r=probe(prefix+source+".gamma",prefix+owner+".policy");
  assert.equal(r.verification,"bounded",source+" "+JSON.stringify(r.diagnostics));
  assert.ok(r.rows.length>0,source);
  totals.programs++;
  writeFileSync(join(out,source.replaceAll("/","-")+".json"),JSON.stringify(r,null,2)+"\n");
  console.log(source,r.rows.map(w=>w.status).join(" "));
  for (const w of r.rows) {
    totals.witnesses++;
    totals.results[w.status]=(totals.results[w.status] ?? 0)+1;
    totals.restarts+=w.reboots?.length ?? 0;
    totals.reclaims+=w.reclaims?.length ?? 0;
    totals.local+=Number(!!w.local);
    if (["replayed","other-execution"].includes(w.status)) {
      assert.ok(w.observed.trace.length && w.proof.holds && w.proof.atoms.length);
      assert.deepEqual(w.inputs,w.observed.trace.filter(t=>t.input).map(t=>({atMs:t.atMs,...t.input})));
    } else {
      assert.equal(w.proof,undefined);
      assert.ok(w.reason);
    }
  }
}
console.log(JSON.stringify(totals));
writeFileSync(join(out,"summary.json"),JSON.stringify(totals,null,2)+"\n");

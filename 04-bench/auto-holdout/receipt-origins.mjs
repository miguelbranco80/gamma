// Rebuild receipt criteria from each old analyzed source without labels.
// The frozen runner records alone determine the denominator.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {auditOrigins} from "./audit-origins.mjs";
import {hash,same} from "../../compiler/bin/model/load.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {receiptTargets} from "../../compiler/bin/model/receipt-criteria.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {checkedReceiptOrigins,originTargets,receiptOrigins} from "../../compiler/bin/model/receipt-origin.mjs";
import {proveReceiptOrigin} from "../../compiler/bin/model/receipt-origin-proof.mjs";
import {replyContrasts} from "../../compiler/bin/model/reply-contrasts.mjs";
import {limit} from "../../compiler/bin/model/receipt-origin-model.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
const dir=process.argv[2], gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert(dir,"Pass a directory produced by history.mjs plan and single");
const manifest=JSON.parse(readFileSync(join(dir,"manifest.json")));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");

const replay={};
const total={analyzed:0,criteria:0,possible:0,reports:0,scripts:0,checks:0,only:0,replies:0,prior:0,single:0,
  pairs:0,kept:0,withoutUniqueness:0,stores:0,changes:0,different:0,open:0,ambiguous:0};
for (const {id,app,sourceSHA256} of manifest) {
  const root=join(dir,"single",app,id), file=join(root,"app.gamma");
  const run=JSON.parse(readFileSync(join(root,"run.json")));
  const bytes=readFileSync(join(root,run.args.at(-1),"report.json"));
  assert.equal(hash(bytes),run.sha256);
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const report=JSON.parse(bytes);
  if (report.status!=="analyzed") continue;
  total.analyzed++;
  const digest=report.evidence.currentInduction.digest;
  const e={remoteRules:await remoteRules(gamma,file,digest)};
  const rules=receiptTargets(e.remoteRules,digest);
  if (!rules.length) continue;
  total.criteria++;
  const groups=originTargets(e.remoteRules,digest);
  if (!groups.length) {console.log(app,id,"no write criterion");continue;}
  total.possible++;
  e.replyContrasts=await replyContrasts(gamma,file,digest,e.remoteRules);
  const o=e.receiptOrigins=await receiptOrigins(gamma,file,digest,e);
  assert.ok(["analyzed","open"].includes(o.status),o.error);
  const rows=checkedReceiptOrigins(JSON.parse(JSON.stringify(e)),digest);
  assert.equal(rows.length,o.rows.length);
  if (rows.length) total.reports++;
  total.stores+=o.stats.stores;
  const p=await enforcedProgram(gamma,file);
  if (o.gaps.length) console.log(app,id,"gaps",o.gaps.join(" "));
  for (const row of rows) {
    const {claim:c,proof,observations}=row;
    auditOrigins(p.machine,row,replay);
    const {targets}=groups.find(g=>g.operation===c.operation && same(g.targets[0].selector,c.selector));
    const again=proveReceiptOrigin(inductionPlan(gamma,file,digest),p,c.operation,targets);
    assert.deepEqual(again.claim,c);
    assert.equal(hash(again.script),proof.digest);
    assert.deepEqual(solve(again.script,limit).split("\n"),proof.expected);
    total.scripts++;
    total.checks+=proof.expected.length;
    total.only+=Number(c.only);
    total.replies+=c.routes.length;
    total.changes+=observations.flat().length;
    console.log(app,id,c.operation,c.only?"only":"partial",c.routes.map(r=>
      r.event+" "+(r.one?"one ":r.prior?"one or more ":"unknown ")+r.pairs.filter(x=>x.equal).length+"/"+r.pairs.length).join(" "),observations.flat().length);
    for (const [i,r] of c.routes.entries()) {
      total.prior+=Number(r.prior);
      total.single+=Number(r.one);
      for (const pair of r.pairs) {
        total.pairs++;
        if (!r.prior) total.ambiguous++;
        else if (pair.equal) {
          total.kept++;
          if (!r.one) total.withoutUniqueness++;
        }
        else if (observations[i].some(z=>z.input===pair.input && z.sent===pair.sent)) total.different++;
        else total.open++;
      }
    }
  }
}
assert.equal(total.kept+total.different+total.open+total.ambiguous,total.pairs);
assert.equal(total.changes,replay.different);
console.log(total,replay);

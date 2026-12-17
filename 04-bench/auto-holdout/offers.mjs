// Recreate quantity proofs with today's compiler and solver. Frozen
// labels never enter the search. The old reports define the denominator.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {auditRecords} from "./audit-records.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {matchContrast} from "../../compiler/bin/model/match-contrast.mjs";
import {offeredOrders,checkedOfferedRecords} from "../../compiler/bin/model/offered-record.mjs";
import {proveOfferedRecord} from "../../compiler/bin/model/offered-record-proof.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {quantities,checkedQuantities} from "../../compiler/bin/model/quantity.mjs";
import {replyContrasts,checkedReplyContrasts} from "../../compiler/bin/model/reply-contrasts.mjs";
import {remoteRules,checkedRemoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {receiptCriteria} from "../../compiler/bin/model/receipt-criteria.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
import {quantityCertificate,limits} from "../../compiler/bin/model/quantity-proof.mjs";

const dir=process.argv[2], gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert(dir,"Pass a directory produced by history.mjs plan and single");
const manifest=JSON.parse(readFileSync(join(dir,"manifest.json")));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");

const handoffs={};
const receipts={programs:0,criteria:0,joined:0,omissions:0};
const comparisons={programs:0,rows:0,stores:0,mixed:0,scalar:0};
const total={analyzed:0,withReply:0,proposed:0,proved:0,stores:0};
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
  if (checkedRemoteRules(e.remoteRules,digest).length) total.withReply++;
  const answers=receiptCriteria(e.remoteRules,digest);
  if (answers.length) receipts.programs++;
  for (const a of answers) {
    receipts.criteria++;
    if (a.joined) receipts.joined++;
    if (a.omissions) receipts.omissions++;
    console.log(app,id,"criterion",a.title,a.body);
  }
  const changes=await replyContrasts(gamma,file,digest,e.remoteRules);
  if (changes) {
    assert.ok(["sampled","unobserved"].includes(changes.status),changes.error);
    const checked=checkedReplyContrasts(JSON.parse(JSON.stringify(changes)),digest,e.remoteRules);
    assert.equal(checked.length,changes.rows.length);
    assert.equal(checked.length>0,changes.status==="sampled");
    if (checked.length) {
      comparisons.programs++;
      comparisons.rows+=checked.length;
      comparisons.stores+=changes.stats.stores;
      if (checked.some(c=>c.prompt.kind==="scalar")) comparisons.scalar++;
      if (checked.some(c=>c.kept.length)) comparisons.mixed++;
      for (const c of checked) console.log(app,id,"reply",c.event,"same",c.kept.join(","),"other",c.other.join(","));
    }
  }
  const r=e.quantities=await quantities(gamma,file,digest,e);
  if (!r) continue;
  total.proposed++;
  assert.ok(["proved","open"].includes(r.status),r.error);
  total.stores+=r.explored.stores;
  const rows=checkedQuantities(JSON.parse(JSON.stringify(e)),digest);
  assert.deepEqual(rows,r.rows);
  assert.equal(rows.length>0,r.status==="proved");
  if (rows.length) total.proved++;
  for (const row of rows) {
    const plan=inductionPlan(gamma,file,digest);
    const c=quantityCertificate(plan,row.claim);
    assert.equal(c.proof.digest,row.proof.digest);
    assert.deepEqual(solve(c.script,limits).split("\n"),c.proof.expected);
  }
  if (rows.length) {
    e.eventRules=await eventRules(gamma,file,digest,undefined,{direct:true});
    e.matchContrast=await matchContrast(gamma,file,digest,e);
    e.offeredRecords=await offeredOrders(gamma,file,digest,e);
    if (e.offeredRecords) {
      const {status,error}=e.offeredRecords;
      assert.ok(["analyzed","open"].includes(status),error);
      const checked=checkedOfferedRecords(JSON.parse(JSON.stringify(e)),digest);
      assert.deepEqual(checked,e.offeredRecords.rows);
      const p=await enforcedProgram(gamma,file);
      for (const {claim,proof} of checked) {
        const plan=inductionPlan(gamma,file,digest);
        const {fields,kept,sites,...proposal}=claim;
        const rerun=proveOfferedRecord(plan,p,proposal);
        assert.deepEqual(rerun.claim,claim);
        assert.equal(rerun.proof.digest,proof.digest);
        assert.deepEqual(solve(rerun.script,limits).split("\n"),proof.expected);
      }
      await auditRecords(e,p,e.offeredRecords,handoffs);
      console.log(app,id,"handoff",status,checked.map(x=>x.claim.kept.length));
    }
  }
  console.log(app,id,r.status,JSON.stringify(rows.map(row=>row.claim)));
}
console.log(total,comparisons,receipts,handoffs);

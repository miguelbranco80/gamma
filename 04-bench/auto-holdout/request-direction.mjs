// A second question on each historical print program. The earlier
// paired proof is not a premise. Select each source independently.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedDirections,requestDirections} from "../../compiler/bin/model/request-direction.mjs";
import {requestRecords} from "../../compiler/bin/model/request-records.mjs";

const root=process.argv[2],compiler=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const manifest=JSON.parse(readFileSync(join(root,"manifest.json")));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const totals={programs:0,answers:0,artwork:0,quantity:0,direct:0,previousLimits:0,retries:0};
for (const {app,id,sourceSHA256} of manifest) if (app==="dispatch") {
  const file=join(root,"single",app,id,"app.gamma");
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const dir=mkdtempSync(join(tmpdir(),"gamma-directions-"));
  try {
    const facts=sourceFacts(compiler,file);
    assert.equal(facts.status,"proved",facts.error);
    const records=await requestRecords(compiler,file,facts);
    assert.equal(records?.status,"analyzed",records?.error);
    const [run,other]=records.rows.filter(r=>r.operation==="Press.book" && r.name==="Run" && r.event==="Select");
    assert.ok(run && !other);
    const report=await requestDirections(compiler,file,facts,dir);
    assert.equal(report?.status,"analyzed",id+" "+report?.error);
    const rows=checkedDirections(report,facts.digest,dir);
    const [row,extra]=rows.filter(r=>r.operation===run.operation && r.event===run.event && r.sent==="sent.quote.run.copies" && r.saved==="saved.run.copies");
    assert.ok(row && !extra);
    for (const retry of rows.filter(r=>r.operation===run.operation && r.event!==run.event && r.sent===row.sent)) {
      assert.deepEqual(retry.bounds,{lower:"0",upper:"0"});
      totals.retries++;
    }
    const answers=execFileSync("z3",[join(dir,report.proof.file)],{encoding:"utf8",timeout:15000}).trim().split(/\s+/);
    assert.deepEqual(answers,report.proof.expected);
    const same=run.fields.filter(f=>f.equal).map(f=>f.path);
    const limits=facts.requestLimits?.rows?.filter(r=>r.operation===run.operation && r.field===row.sent);
    const exact=row.bounds?.lower==="0" && row.bounds.upper==="0";
    assert.equal(hash(readFileSync(file)),sourceSHA256);
    totals.programs++;
    totals.answers+=answers.length;
    totals.artwork+=Number(same.includes("artwork"));
    totals.quantity+=Number(same.includes("copies"));
    totals.direct+=Number(exact);
    totals.previousLimits+=Number(!!limits?.length);
    console.log(JSON.stringify({id,same,limits,direction:row.signs,bounds:row.bounds}));
  } finally {rmSync(dir,{recursive:true,force:true});}
}
assert.deepEqual({...totals,answers:0},
  {programs:23,answers:0,artwork:23,quantity:22,direct:22,previousLimits:0,retries:2});
console.log(JSON.stringify(totals));

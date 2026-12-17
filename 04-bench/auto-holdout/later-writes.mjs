// Regenerate every exchange, rerun each exported proof and exercise
// every example through an independent SQLite driver.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,readdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {auditAll} from "./audit-all.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
import {join,resolve} from "node:path";
import {hash} from "../../compiler/bin/model/load.mjs";
import {program} from "../../compiler/bin/model/upgrade-store.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {exchanges} from "../../compiler/bin/model/exchanges.mjs";

const dir=process.argv[2];
assert(dir,"Pass a directory produced by history.mjs plan and single");
const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const manifest=JSON.parse(readFileSync(join(dir,"manifest.json")));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const sum={files:0,reports:0,rows:0,confirmed:0,paired:0,excluded:0,open:0,earlierExclusions:0,fields:{},
  fixed:0,scripts:0,checks:0,unknown:0,inserted:0,insertedPairs:0};
const totals={};
const known=r=>!!(r.pairs?.length||r.example);

function verifyFields(report,out) {
  const files=new Set(readdirSync(out));
  function verify(proof,name=proof.file) {
    assert.ok(files.delete(name),name);
    const script=readFileSync(join(out,name),"utf8");
    assert.equal(hash(script),proof.digest);
    const answers=solve(script,report.bounds).split("\n");
    assert.deepEqual(answers,proof.expected);
    sum.checks+=answers.length;
    sum.unknown+=answers.filter(x=>x==="unknown").length;
    sum.scripts++;
  }
  verify(report.proof,"exchanges.smt2");
  if (report.afterInput?.proof) verify(report.afterInput.proof,"after-input.smt2");
  for (const row of report.tokenWrites?.rows??[]) if (row.history?.proof) verify(row.history.proof);
  for (const row of report.rows) for (const [i,field] of row.fields.entries()) {
    if (!field.determinedBy || field.derivation || field.fixedCheck!==undefined) continue;
    const index=row.checks.indexOf(field.determinedBy);
    assert.ok(index>=0);
    assert.equal(report.proof.expected[row.check],"sat");
    assert.equal(report.proof.expected[row.check+1+index*row.fields.length+i],"unsat");
  }
  if (!report.fixedFields) return assert.equal(files.size,0);
  const {proof,claims}=report.fixedFields;
  verify(proof);
  assert.equal(files.size,0);
  for (const [i,c] of claims.entries()) {
    assert.deepEqual(proof.expected.slice(c.query,c.query+3),["sat","unsat","unsat"]);
    if (c.from?.digest) {
      assert.equal(c.from.digest,report.proof.digest);
      assert.equal(report.proof.expected[c.from.directBase],"sat");
      assert.equal(report.proof.expected[c.from.directQuery],"unsat");
    }
    for (const row of report.rows) for (const field of row.fields) if (field.fixedCheck===i) {
      assert.equal(c.operation,row.operation);
      assert.equal(c.field,"sent."+field.name);
      assert.equal(field.status,"determined");
      sum.fixed++;
    }
  }
}

for (const {app,id,sourceSHA256,group} of manifest) {
  if (group==="static") continue;
  const file=join(dir,"single",app,id,"app.gamma");
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  sum.files++;
  const source=inductionPlan(gamma,file,undefined,{exchange:true});
  if (!source.handlers.some(h=>h.routes.some(r=>r.sends.some(s=>s.kind==="write")))) continue;
  const {digest}=source;
  const out=mkdtempSync(join(tmpdir(),"gamma-exchange-audit-"));
  let report;
  try {
    report=await exchanges(gamma,file,digest,out);
    if (!report) continue;
    if (report.rows?.some(r=>!known(r) && r.reachability!=="excluded")) {
      const hints=await remoteRules(gamma,file,digest);
      const retry=mkdtempSync(join(out,"retry-"));
      report=await exchanges(gamma,file,digest,retry,{remoteRules:hints});
      verifyFields(report,retry);
    } else verifyFields(report,out);
  } finally { rmSync(out,{recursive:true,force:true}); }
  assert.ok(["analyzed","no-replay"].includes(report.status),file+" "+(report.error??report.status));
  sum.reports++;
  const {machine}=await program(gamma,file);
  assert.equal(report.program.digest,digest);
  auditAll(report,machine,totals);
  for (const row of report.rows) {
    sum.rows++;
    if (known(row)) sum.confirmed++;
    else if (row.reachability==="excluded") sum.excluded++;
    else sum.open++;
    if (row.pairs?.length) sum.paired++;
    if (row.earlierWrite?.status==="excluded") sum.earlierExclusions++;
    for (const f of row.fields) sum.fields[f.status]=(sum.fields[f.status]??0)+1;
    if (row.insertedInput) {
      sum.inserted++;
      sum.insertedPairs+=row.pairs.filter(p=>!["continuation","startVariation"].includes(p.from)).length;
    }
  }
}
assert.equal(sum.files,189);
assert.equal(sum.rows,sum.confirmed+sum.excluded+sum.open);
for (const key of ["reports","rows","paired"]) assert.equal(totals[key],sum[key]);
assert.equal(totals.sides,2*totals.pairs+totals.examples);
console.log({summary:sum,sqlite:totals});

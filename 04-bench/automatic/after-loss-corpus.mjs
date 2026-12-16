// Keep every report, including programs with no writes or no matched
// restarts. The count is over projected scalar fields, not applications.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { corpus } from "./bare.mjs";

assert.equal(process.argv.length,3,"Usage: node 04-bench/automatic/after-loss-corpus.mjs NEW_DIRECTORY");
const dir = resolve(process.argv[2]), compiler = resolve(import.meta.dirname,"../../compiler/bin/gamma");
mkdirSync(dir);
const results = [];
for (const {file,executable,sha256} of corpus(join(dir,"programs"))) if (executable) {
  const out = "review-" + results.length;
  const run = spawnSync(compiler,["review",join("programs",file),"--recover","--out",out,"--json"],
    {cwd:dir,encoding:"utf8",timeout:240000,maxBuffer:128<<20});
  assert.ifError(run.error);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status,"analyzed",file+" "+(report.error??report.blocked));
  const {afterLoss:study,recovery,currentAnswers} = report.evidence;
  const audit = currentAnswers?.recovery;
  if (currentAnswers?.rows?.length) assert.ok(["sampled","unobserved"].includes(audit?.status),file);
  assert.equal(recovery.status,"sampled");
  if (study) assert.equal(study.status,"analyzed",file+" "+study.error);
  const rows = study?.rows ?? [], fields = rows.flatMap(r=>r.fields);
  const count = {
    programs:1, applicable:Number(rows.length > 0),
    withAnswerFields:Number(audit?.status==="sampled"), answersBefore:audit?.before??0,
    answersAfter:audit?.after??0, compared:audit?.compared??0, skipped:audit?.skipped??0,
    transitions:currentAnswers?.rows?.length??0,
    withExamples:currentAnswers?.rows?.filter(r=>r.witness!==undefined).length??0,
    rows:rows.length, sampled:rows.filter(r=>r.sample).length, observations:study?.samples.observations ?? 0,
    skippedConcurrent:study?.samples.skippedConcurrent.length ?? 0,
    withOthers:rows.filter(r=>r.concurrentSample).length,
    concurrentObservations:study?.samples.concurrent.observations ?? 0,
    concurrentMatched:study?.samples.concurrent.matchedCases.length ?? 0,
    later:rows.filter(r=>!r.direct).length, fields:fields.length,
    induction:fields.filter(f=>f.equal.some(l=>l.via==="induction")).length,
    expression:fields.filter(f=>f.equal.length && f.equal.every(l=>l.via==="stable-expression")).length,
    beforeReply:fields.filter(f=>!f.equal.length && f.beforeReply?.length).length,
    different:rows.reduce((n,r)=>n+r.fields.filter(f=>!f.equal.length && !f.beforeReply?.length &&
      r.kind==="write" && r.sample?.unmatched.some(u=>u.field===f.name)).length,0),
  };
  count.open = count.fields-count.induction-count.expression-count.beforeReply-count.different;
  assert.ok(count.open >= 0);
  results.push({file,sha256,out,count});
  console.log(file,count.rows,count.fields,count.open);
}
assert.equal(results.length,22);
const totals = {};
for (const {count} of results) for (const [k,n] of Object.entries(count)) totals[k] = (totals[k] ?? 0) + n;
writeFileSync(join(dir,"results.json"),JSON.stringify({totals,results},null,2)+"\n");
console.log(totals);

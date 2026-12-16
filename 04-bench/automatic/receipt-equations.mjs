// Repeat an existing survey with the prefixes that reached an actual
// receipt. Keep programs with no such prefix in the denominator.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,readdirSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,relative,resolve } from "node:path";
import { afterRead } from "../../compiler/bin/model/after-read.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { question } from "../../compiler/bin/model/receipt-equation.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dirs = process.argv.slice(2);
const alternatives = dirs[0]==="--alternatives";
if (alternatives) dirs.shift();
const reopen = !alternatives && dirs[0]==="--reopen";
if (reopen) dirs.shift();
const explain = reopen && dirs[0]==="--explain";
if (explain) dirs.shift();
assert(dirs.length,"node receipt-equations.mjs [--alternatives | --reopen [--explain]] REVIEW_DIRECTORY ...");

// Missing samples alone cannot establish that a lookup is impossible.
// Require every commit of the checked loss handler to end without a send.
function missing(plan,q) {
  const [h,other] = plan.handlers.filter(h=>h.from===q.from && h.event===q.loss);
  const ends = new Set(plan.states.filter(s=>s.terminal).map(s=>s.tag));
  if (other || !h?.routes.length || !h.routes.every(r=>r.entered && ends.has(r.to) &&
      !r.sends.length && !r.localReplies.length)) return {classification:"unreached"};
  return {classification:"terminal-without-read",line:h.line,targets:[...new Set(h.routes.map(r=>r.to))]};
}

for (const dir of dirs) {
  const rows = readdirSync(dir).filter(name=>/^review-\d+$/.test(name));
  const paths = rows.length ? rows.map(name=>join(dir,name)) :
    readdirSync(join(dir,"single")).map(name=>join(dir,"single",name,"proof"));
  if (alternatives) {
    const counts = {programs:paths.length,exercised:0,histories:0,reopens:0,later:0};
    for (const path of paths) {
      const {files:[src],evidence:e} = JSON.parse(readFileSync(join(path,"report.json")));
      const r = await afterRead(bin,resolve(path,"..",src),e);
      if (!r) continue;
      assert(["sampled","unreached"].includes(r.status),path+" "+r.error);
      counts.exercised += Number(!!r.rows.length);
      for (const row of r.rows) {
        counts.histories++;
        counts.reopens += row.reboots.length;
        counts.later += Number(!!row.later);
        assert.equal(row.reboots.length,Number(row.loss==="UncertainCrash"));
        if (row.later) {
          assert.equal(row.read.kind,row.follow.kind);
          assert.deepEqual(row.read.payload,row.follow.payload);
          assert.notEqual(row.read.attemptId,row.follow.attemptId);
        }
      }
    }
    console.log(dir, JSON.stringify(counts));
    continue;
  }
  const counts = {programs:paths.length,comparisons:0,proved:0,open:0,unsupported:0,publicDifferences:0,unreached:0};
  for (const path of paths.sort()) {
    const {files:[src],evidence:e} = JSON.parse(readFileSync(join(path,"report.json")));
    const samples = e.receiptPaths?.samples ?? [];
    if (!samples.length) continue;
    const file = resolve(path,"..",src), digest = e.currentExecutions.program.digest;
    const out = mkdtempSync(join(tmpdir(),"gamma-receipt-survey-"));
    try {
      const groups = new Map(samples.map((s,i)=>[i,[s.start.inputs]]));
      const r = await receiptPaths(bin,file,digest,{groups,gaps:[]},e.afterLoss,out,
        reopen ? "UncertainCrash" : "TimedOut");
      if (reopen && r.status==="unreached") assert.equal(r.samples.length,0);
      else assert.equal(r.status,"sampled",path+" "+(r.error??""));
      assert.equal(r.program.digest,digest);
      let plan;
      for (const prior of samples) {
        const target = question(prior,reopen ? prior.write.kind+"::UncertainCrash" : undefined);
        const i = r.samples.findIndex(s=>JSON.stringify(target)===JSON.stringify(question(s)));
        if (reopen && i<0) {
          counts.unreached++;
          if (explain) {
            plan ??= inductionPlan(bin,file,digest);
            (counts.missing??=[]).push({review:relative(dir,path),...target,...missing(plan,target)});
          }
          continue;
        }
        assert(i>=0,path);
        const s = r.samples[i];
        if (reopen) {
          assert.equal(s.recovered.history.read.boot,2);
          assert.equal(s.recovered.history.reboots.length,1);
        } else if (prior.difference) assert(s.difference,path);
        const row = r.agreement.rows.find(x=>x.sample===i);
        assert(["proved","open","unsupported"].includes(row.status));
        counts.comparisons++;
        counts[row.status]++;
        counts.publicDifferences+=Number(!!s.difference);
        if (row.status!=="proved") continue;
        assert(s.sameTerminal && !s.difference);
        const script = join(out,row.proof.file);
        assert.equal(row.proof.build,digest);
        assert.equal(row.proof.digest,hash(readFileSync(script)));
        assert.deepEqual(invoke(out,"z3",[script]).stdout.trim().split(/\r?\n/),["sat","unsat"]);
      }
    } finally { rmSync(out,{recursive:true,force:true}); }
  }
  console.log(dir,JSON.stringify(counts));
}

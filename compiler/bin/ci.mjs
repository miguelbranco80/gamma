#!/usr/bin/env node
// Compile the owner's list before asking the existing gate to check it.
// No discovery result, sample or archived report can grant a pass.
import { lstatSync,mkdirSync,realpathSync,writeFileSync } from "node:fs";
import { basename,join } from "node:path";
import { parse } from "./core.mjs";
import { owner,checkOwner } from "./core/owner.mjs";
import { structural } from "./core/analysis.mjs";
import { recheck } from "./core/archive.mjs";
import { review } from "./core/review.mjs";
import { hash,read,requireThat,same } from "./model/load.mjs";
import { runScenarios } from "./test.mjs";

const [compiler,file,...args] = process.argv.slice(2);
const result = {schema:"gamma-ci/1",status:"unverified",failures:[],assumptions:[],boundaries:[]};

async function check() {
  const {test,out,recheck:prior,...opts} = parse(args,true);
  const units = owner(compiler,file,opts,result);
  const calculation = units[0].report.role === "calculation";
  requireThat(!calculation || !test,"Local calculations use proof obligations only");
  if (out) mkdirSync(out,{mode:0o700});
  if (prior) requireThat(lstatSync(prior).isDirectory(),"Expected a CI evidence directory");
  const config = {...opts,...out && {out:join(out,"proof")},...prior && {recheck:join(prior,"proof")}};
  const core = result.verification = await (prior ? recheck : review)(compiler,file,config);
  result.failures.push(...core.failures);
  if (core.status !== "met" || !core.completed || !core.required.length)
    result.failures.push({id:"verification",reason:core.status === "analyzed" ? "No required claims" : "Requirements were not met"});
  checkOwner(units,core);

  if (!calculation) {
    const path = test ?? file.replace(/\.gamma$/,".test.gamma");
    const digest = hash(read(path));
    const tests = result.tests = await runScenarios(compiler,path);
    requireThat(digest === tests.digest && digest === hash(read(path)),"Scenario file changed during execution");
    requireThat(same(tests.programs.map(p=>realpathSync(p.file)).sort(),units.map(u=>realpathSync(u.file)).sort()),
      "Test must exercise exactly the selected program and peer");
    for (const p of tests.programs) {
      const i = units.findIndex(u=>realpathSync(u.file) === realpathSync(p.file));
      requireThat(core.subjects[i].program === p.digest,"Tested a different build of "+p.file);
      p.file = basename(p.file);
    }
    tests.file = basename(path);
    if (tests.status !== "passed") result.failures.push({id:"test/"+tests.example.id,reason:tests.example.error,order:tests.example.order});
  }
  for (const [i,u] of units.entries())
    requireThat(same(structural(compiler,u.file,i ? {} : opts).report.input,u.report.input),"Owner inputs changed while running tests");
  const manifest = JSON.stringify({schema:result.schema,required:core.required,assumptions:result.assumptions,
    boundaries:result.boundaries,tests:result.tests},null,2)+"\n";
  if (out) writeFileSync(join(out,"manifest.json"),manifest,{flag:"wx"});
  if (prior) {
    const file = join(prior,"manifest.json");
    requireThat(lstatSync(file).isFile() && read(file) === manifest,"CI manifest differs from the fresh run");
    requireThat(core.recheck?.status === "reproduced","Core evidence was not reproduced");
  }
  if (!result.failures.length) result.status = "met";
}

function summary() {
  const core = result.verification;
  console.log(result.status.toUpperCase()+" · "+(core?.required.length ?? 0)+" requirements"+
    (core?.recheck ? " · archive "+core.recheck.status : ""));
  for (const [i,s] of (core?.subjects ?? []).entries()) {
    const prefix = i ? "peer/" : "";
    const optional = s.questions.filter(q=>["open","conditional"].includes(q.status));
    const proven = s.questions.filter(q=>q.status === "proved").length;
    const reached = s.questions.filter(q=>q.status === "reached").length;
    console.log(" ",s.file,"·",proven,"proved ·",reached,"reached ·",optional.length,"open or conditional");
    if (s.temporal) {
      console.log("  TLC ·",s.temporal.scope,s.temporal.time,"· FIFO",s.temporal.fifo || "abstract");
      for (const p of s.temporal.results) {
        const required = core.required.includes(prefix+"model/"+p.key);
        if (!required && !core.required.includes(prefix+"model/fair/"+p.key)) continue;
        console.log("   ",p.key,p.status,"·",p.graph.nodes,"states",required ? "· required" : "· without declared fairness");
      }
    }
    if (optional.length) console.log("  Includes",optional.slice(0,4).map(q=>q.id).join(", "), "· see --json for all questions");
    for (const q of s.questions.filter(q=>q.status==="refuted").slice(0,3))
      console.log("  Refuted",q.id, q.executions?.length ? JSON.stringify(q.executions[0]) : q.reason ?? "");
  }
  if (core?.upgrade) for (const row of core.upgrade.checks) {
    if (core.required.includes(row.id))
      console.log(" ",row.id,row.status,row.kind === "sample" ? "· sampled restarts" : "");
  }
  if (core?.joint) for (const row of core.joint.results)
    if (core.required.includes("joint/"+row.key)) console.log("  joint/"+row.key,row.status,"· finite schedule");
  for (const a of result.assumptions) console.log(" ",a.file,a.kind,a.name,"·",a.body);
  for (const b of result.boundaries) console.log(" ",b.id,"·",b.scope);
  if (result.tests) console.log("  SQLite ·",result.tests.status,"·",result.tests.orders,"orders ·",result.tests.assertions,"assertions");
  for (const f of result.failures) console.log(" ",f.id,"·",f.reason,f.order ? "· lines "+f.order.join(", ") : "");
  console.log("Required claims and replay checks gate this run. External effects need separate evidence.");
}

try { await check(); }
catch (error) {
  result.failures.push({id:"ci",reason:error.stderr?.toString().trim() || error.message});
  process.exitCode = 2;
}
if (args.includes("--json")) console.log(JSON.stringify(result));
else summary();
if (result.status !== "met") process.exitCode ||= 1;

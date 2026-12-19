// Repeatable regression inventory. No policy, peer selection or release
// requirements. Keep counts by question and result, including omissions.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { complete } from "../../compiler/bin/core/analysis.mjs";
import { review } from "../../compiler/bin/core/review.mjs";

const root = resolve(import.meta.dirname,"../..");
const compiler = resolve(root,"compiler/bin/gamma");
const tracked = execFileSync("git",["ls-files","-z","04-bench/*.gamma"],{cwd:root,encoding:"utf8"});
const files = tracked.split("\0").filter(f=>f && /^\s*(machine|task)\s+/m.test(readFileSync(resolve(root,f),"utf8")));
const args = process.argv.slice(2);
if (!["","--temporal","--temporal --monotone-time"].includes(args.join(" ")))
  throw Error("Use core-sweep.mjs [--temporal [--monotone-time]]");
const options = {temporal:args.includes("--temporal"),monotone:args.includes("--monotone-time")};
const counts = {}, results = [];
const schedule = {programs:0,clock:options.monotone ? "monotone" : "default",matched:0,commits:0,
  properties:{},cycles:{},races:{},refined:0};
function add(group,status) { group[status] = 1+(group[status] ?? 0); }
for (const file of files) {
  const report = await review(compiler,resolve(root,file),options);
  const [u] = report.subjects;
  const summary = {file,status:report.status,failures:report.failures,sites:u?.sites,
    program:u?.program,inventory:u?.inventory,complete:!!u && complete(u),traces:u?.traces?.length ?? 0,rows:[]};
  if (u?.temporal) {
    const {results,cycles,races,histories,prior} = u.temporal;
    const matched = histories.filter(h=>h.status === "matched");
    const commits = matched.reduce((n,h)=>n+h.decisions,0);
    schedule.programs++;
    schedule.refined += Number(!!prior.length);
    schedule.matched += matched.length;
    schedule.commits += commits;
    for (const q of results) add(schedule.properties,q.status);
    for (const c of cycles) add(schedule.cycles,c.status);
    for (const r of races) add(schedule.races,r.status);
    summary.schedule = {properties:results.map(({key,status,active})=>({key,status,active})),
      cycles:cycles.map(({claims,status,reason,divergence})=>({claims,status,reason,divergence})),
      races:races.map(({from,caller,offsetMs,status})=>({from,caller,offsetMs,status})),
      graph:results[0].graph,matched:matched.length,commits,refinements:prior.length};
  }
  for (const q of u?.questions ?? []) {
    const byKind = counts[q.kind] ??= {};
    byKind[q.status] = (byKind[q.status] ?? 0) + 1;
    summary.rows.push({id:q.id,status:q.status,line:q.line,reason:q.reason});
  }
  if (!summary.complete || !u?.compiled || report.status === "unverified") process.exitCode = 1;
  results.push(summary);
}
const total = key=>results.reduce((n,r)=>n+(r[key] ?? 0),0);
console.log(JSON.stringify({programs:files.length,sites:total("sites"),traces:total("traces"),counts,...(options.temporal && {schedule}),results},null,2));

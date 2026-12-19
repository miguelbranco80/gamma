// Repeatable regression inventory. No policy or release requirements.
// Keep counts by primary subject and result, including omissions.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspect } from "../../compiler/bin/core/load.mjs";
import { complete } from "../../compiler/bin/core/analysis.mjs";
import { review } from "../../compiler/bin/core/review.mjs";

const root = resolve(import.meta.dirname,"../..");
const compiler = resolve(root,"compiler/bin/gamma");
const tracked = execFileSync("git",["ls-files","-z","04-bench/*.gamma"],{cwd:root,encoding:"utf8"});
const files = tracked.split("\0").filter(f=>f && /^\s*(machine|task)\s+/m.test(readFileSync(resolve(root,f),"utf8")));
const args = process.argv.slice(2);
const link = args.includes("--link-callers");
if (new Set(args).size !== args.length || args.some(a=>!["--link-callers","--temporal","--monotone-time"].includes(a)) ||
    args.includes("--monotone-time") && !args.includes("--temporal"))
  throw Error("Use core-sweep.mjs [--link-callers] [--temporal [--monotone-time]]");

// Link a caller only if exactly one tracked worker implements that
// operation and the complete wire interface, including refinements.
// Keep workers alone as primaries to avoid guessing a caller version.
const peers = new Map();
if (link) {
  const tasks = new Map(), workers = new Map();
  for (const file of files) {
    const {plan} = inspect(compiler,resolve(root,file)).graph;
    const ports = plan.exchanges.entries.filter(e=>e.port && !e.reply);
    if (ports.length !== 1) continue;
    const [{operation,port:{subject,reply,answer}}] = ports;
    const key = JSON.stringify([operation,subject,reply,answer]);
    if (plan.exchanges.task) tasks.set(file,key);
    else {
      if (!workers.has(key)) workers.set(key,[]);
      workers.get(key).push(file);
    }
  }
  for (const [task,key] of tasks) if (workers.get(key)?.length === 1) peers.set(task,workers.get(key)[0]);
}
const options = {temporal:args.includes("--temporal"),monotone:args.includes("--monotone-time")};
const counts = {}, results = [];
const schedule = {programs:0,clock:options.monotone ? "monotone" : "default",matched:0,commits:0,
  properties:{},cycles:{},races:{},refined:0,commands:{bounded:0,attained:0,cycle:0}};
function add(group,status) { group[status] = 1+(group[status] ?? 0); }
for (const file of files) {
  const peer = peers.get(file);
  const report = await review(compiler,resolve(root,file),{...options,peer:peer && resolve(root,peer)});
  const [u] = report.subjects;
  const summary = {file,peer,status:report.status,failures:report.failures,sites:u?.sites,
    program:u?.program,inventory:u?.inventory,complete:!!u && complete(u),traces:u?.traces?.length ?? 0,rows:[]};
  if (u?.temporal) {
    const {results,cycles,races,histories,prior,bounds} = u.temporal;
    const matched = histories.filter(h=>h.status === "matched");
    const commits = matched.reduce((n,h)=>n+h.decisions,0);
    schedule.programs++;
    schedule.refined += Number(!!prior.length);
    schedule.matched += matched.length;
    schedule.commits += commits;
    for (const q of results) add(schedule.properties,q.status);
    for (const c of cycles) add(schedule.cycles,c.status);
    for (const r of races) add(schedule.races,r.status);
    for (const b of bounds) {
      add(schedule.commands,b.status);
      if (b.status === "bounded" && b.observed?.count === b.limit) schedule.commands.attained++;
    }
    summary.schedule = {bounds:bounds.map(({operation,status,limit,observed})=>({operation,status,limit,observed})),
      properties:results.map(({key,status,active})=>({key,status,active})),
      cycles:cycles.map(({claims,status,reason,divergence})=>({claims,status,reason,divergence})),
      races:races.map(({from,caller,offsetMs,status})=>({from,caller,offsetMs,status})),
      graph:results[0].graph,matched:matched.length,commits,refinements:prior.length};
  }
  for (const q of u?.questions ?? []) {
    const byKind = counts[q.kind] ??= {};
    byKind[q.status] = (byKind[q.status] ?? 0) + 1;
    summary.rows.push({id:q.id,status:q.status,line:q.line,reason:q.reason});
  }
  if (link && u?.role === "task" && !peer) {
    summary.failures.push({id:"link",reason:"No unique compatible worker"});
    process.exitCode = 1;
  }
  if (!summary.complete || !u?.compiled || report.status === "unverified") process.exitCode = 1;
  results.push(summary);
}
const total = key=>results.reduce((n,r)=>n+(r[key] ?? 0),0);
console.log(JSON.stringify({programs:files.length,...(link && {linked:peers.size}),sites:total("sites"),traces:total("traces"),counts,...(options.temporal && {schedule}),results},null,2));

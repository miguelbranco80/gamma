// Repeatable regression inventory. No policy or release requirements.
// Keep counts by primary subject and result, including omissions.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspect } from "../../compiler/bin/core/load.mjs";
import { same } from "../../compiler/bin/model/load.mjs";
import { complete } from "../../compiler/bin/core/analysis.mjs";
import { review } from "../../compiler/bin/core/review.mjs";

const root = resolve(import.meta.dirname,"../..");
const compiler = resolve(root,"compiler/bin/gamma");
const tracked = execFileSync("git",["ls-files","-z","04-bench/*.gamma"],{cwd:root,encoding:"utf8"});
const files = tracked.split("\0").filter(f=>f && /^\s*(machine|task)\s+/m.test(readFileSync(resolve(root,f),"utf8")));
const args = process.argv.slice(2);
const link = args.includes("--link-callers"),audit = args.includes("--audit-bounds"),joint = args.includes("--joint");
if (new Set(args).size !== args.length || args.some(a=>!["--link-callers","--temporal","--monotone-time","--audit-bounds","--joint"].includes(a)) ||
    joint && !link || (args.includes("--monotone-time") || audit || joint) && !args.includes("--temporal"))
  throw Error("Use core-sweep.mjs [--link-callers] [--temporal [--monotone-time] [--audit-bounds] [--joint (requires --link-callers)]]");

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
const schedule = {programs:0,clock:options.monotone ? "monotone" : "default",matched:0,commits:0,work:0,
  wakes:{histories:0,cuts:0,RunnableNow:0,DueAt:0,Blocked:0,held:0,recovered:0,timers:0},publications:0,
  properties:{},cycles:{},races:{},refined:0,commands:{bounded:0,attained:0,cycle:0}};
if (audit) schedule.audit = totals();
if (audit && link) schedule.linkedAudit = totals();
if (joint) schedule.joint = {pairs:0,properties:{},cycles:{},matched:0,decisions:0,commits:0,work:0};
function totals() {
  return {programs:0,checked:0,settlements:0,calls:0,wakes:{programs:0,histories:0,cuts:0},attained:{commands:0,settlements:0,calls:0}};
}

// Freeze the denominator before asking for proofs. A kernel failure
// or a different second table must never remove an expected claim.
function inventory(file,u,subject,group) {
  const modes = inspect(compiler,resolve(root,file)).graph.plan.replySchema.operations;
  const rows = u.temporal.bounds.filter(b=>b.status === "bounded");
  const required = rows.map(b=>[b.operation,b.limit]);
  const expected = rows.filter(b=>b.kind === "send").map(b=>
    [b.operation,b.limit,modes.find(o=>o.operation === b.operation)?.mode]);
  const digest = u.temporal.projection.digest, samples = u.wakes ?? [];
  function check(next) {
    const proved = next.kernel?.bounds.filter(b=>b.subject === subject) ?? [];
    const possible = next.kernel?.workers?.filter(w=>w.subject === subject) ?? [];
    const audited = name=>next.kernel.theorems.some(t=>t.name === name);
    const worker = same(expected,possible.map(w=>[w.operation,w.limit,w.mode])) && possible.every(w=>
      w.table === digest && audited(w.settlements) &&
      (w.mode === "write" ? audited(w.calls) : w.mode === "read" && !w.calls));
    if (!next.completed || !worker || next.failures.length || !same(u.input,next.subjects[subject]?.input) ||
        !same(required,proved.map(b=>[b.operation,b.limit])) ||
        !proved.every(b=>b.table === digest && audited(b.theorem))) return false;
    const wakes = next.kernel.wakes;
    const results = wakes?.histories.filter(h=>h.subject === subject) ?? [];
    if (!same(samples,next.subjects[subject].wakes ?? []) ||
        !same(samples.map(s=>[s.trace,s.cuts,s.digest]),results.map(h=>[h.trace,h.proofs.length,h.digest])) ||
        !results.every(h=>h.proofs.every(audited)) || samples.length && !wakes.laws.every(audited)) return false;
    if (samples.length) {
      group.wakes.programs++;
      group.wakes.histories += samples.length;
      group.wakes.cuts += samples.reduce((n,s)=>n+s.cuts,0);
    }
    if (required.length) group.programs++;
    group.checked += proved.length;
    group.settlements += possible.length;
    group.calls += possible.filter(w=>w.calls).length;
    for (const b of rows) {
      if (b.observed?.count === b.limit) group.attained.commands++;
      const w = possible.find(p=>p.operation === b.operation);
      if (!w) continue;
      if (b.worker?.settlements.count === b.limit) group.attained.settlements++;
      if (w.calls && b.worker?.calls.count === b.limit) group.attained.calls++;
    }
    return true;
  }
  return {file,subject,count:required.length+samples.length,check};
}

const measured = ({operation,status,limit,observed,worker})=>({operation,status,limit,observed,worker});
function add(group,status) { group[status] = 1+(group[status] ?? 0); }
for (const file of files) {
  const peer = peers.get(file);
  const opts = {...options,peer:peer && resolve(root,peer),joint:joint && !!peer};
  const report = await review(compiler,resolve(root,file),opts);
  const [u] = report.subjects;
  const summary = {file,peer,status:report.status,failures:report.failures,sites:u?.sites,
    program:u?.program,inventory:u?.inventory,complete:!!u && complete(u),traces:u?.traces?.length ?? 0,rows:[]};
  if (opts.joint && !report.joint) {
    summary.failures.push({id:"joint",reason:"Missing joint schedule"});
    process.exitCode = 1;
  }
  if (report.joint) {
    const {results,cycles,histories} = report.joint, group = schedule.joint;
    group.pairs++;
    for (const q of results) add(group.properties,q.status);
    for (const c of cycles) add(group.cycles,c.status);
    const matched = [...histories,...cycles.map(c=>c.correspondence)].filter(h=>h?.status === "matched");
    group.matched += matched.length;
    for (const h of matched) {
      group.decisions += h.decisions;
      group.commits += h.commits.length;
      group.work += h.work.length;
    }
    summary.joint = {graph:results[0].graph,matched:matched.length,work:matched.reduce((n,h)=>n+h.work.length,0),
      properties:results.map(({key,status,active})=>({key,status,active})),
      cycles:cycles.map(({claims,status,reason,waiting,published})=>({claims,status,reason,waiting,published}))};
  }
  if (u?.temporal) {
    for (const subject of report.subjects) {
      schedule.publications += subject.publications?.length ?? 0;
      for (const sample of subject.wakes ?? []) {
        schedule.wakes.histories++;
        for (const key of ["cuts","held","recovered","timers"]) schedule.wakes[key] += sample[key];
        for (const [key,n] of Object.entries(sample.counts)) schedule.wakes[key] += n;
      }
    }
    const {results,cycles,races,histories,prior,bounds} = u.temporal;
    const matched = histories.filter(h=>h.status === "matched");
    const commits = matched.reduce((n,h)=>n+h.decisions,0);
    schedule.programs++;
    schedule.refined += Number(!!prior.length);
    schedule.matched += matched.length;
    schedule.commits += commits;
    const work = matched.reduce((n,h)=>n+h.work.length,0);
    schedule.work += work;
    for (const q of results) add(schedule.properties,q.status);
    for (const c of cycles) add(schedule.cycles,c.status);
    for (const r of races) add(schedule.races,r.status);
    for (const b of bounds) {
      add(schedule.commands,b.status);
      if (b.status === "bounded" && b.observed?.count === b.limit) schedule.commands.attained++;
    }
    summary.schedule = {bounds:bounds.map(measured),
      properties:results.map(({key,status,active})=>({key,status,active})),
      cycles:cycles.map(({claims,status,reason,divergence})=>({claims,status,reason,divergence})),
      races:races.map(({from,caller,offsetMs,status})=>({from,caller,offsetMs,status})),
      graph:results[0].graph,matched:matched.length,commits,work,refinements:prior.length};
    const linked = peer && report.subjects[1];
    if (peer && !linked?.temporal) {
      summary.failures.push({id:"peer",reason:"Missing linked schedule"});
      process.exitCode = 1;
    }
    if (linked?.temporal) summary.schedule.peerBounds = linked.temporal.bounds.map(measured);
    if (audit) {
      const checks = [inventory(file,u,0,schedule.audit)];
      if (linked?.temporal) checks.push(inventory(peer,linked,1,schedule.linkedAudit));
      if (checks.some(c=>c.count)) {
        const next = await review(compiler,resolve(root,file),{...opts,lean:true});
        for (const c of checks) if (c.count) {
          if (c.check(next)) summary.schedule.lean = next.kernel.digest;
          else {
            summary.failures.push({id:"audit",file:c.file,reason:"Could not reproduce all bounds and wake snapshots in Lean",failures:next.failures});
            process.exitCode = 1;
          }
        }
      }
    }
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

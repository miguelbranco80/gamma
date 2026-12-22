import { mkdirSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { structural,prepare,certify,complete } from "./analysis.mjs";
import { bind,compareCounts,demonstrate,demonstratePair } from "./evidence.mjs";
import { archiveProgram,checkInputs,profile } from "./identity.mjs";
import { jointReview } from "./joint.mjs";
import { temporal } from "./temporal.mjs";
import { checkProtocol } from "./kernel.mjs";
import { previousProgram,upgrade } from "./upgrade.mjs";

const aliases = {Inv:"invariant",Reach:"witness",Live:"liveness"};

function resolve(units,name,joint) {
  if (name.startsWith("joint/"))
    return {name,joint:true,model:true,rows:joint?.results.filter(q=>q.key === name.slice(6)) ?? []};
  const peer = name.startsWith("peer/"), key = peer ? name.slice(5) : name;
  const unit = units[Number(peer)];
  const peak = /^(peak|calls|settlements)\/([^/]+)\/(0|[1-9]\d*)$/.exec(key);
  if (unit && peak && Number.isSafeInteger(Number(peak[3]))) {
    const rows = unit.report.temporal?.bounds.filter(r=>r.operation === peak[2]) ?? [];
    return {name,unit,peak:Number(peak[3]),counter:peak[1],operation:peak[2],rows};
  }
  if (unit && key.startsWith("model/")) {
    const rows = unit.report.temporal?.results.filter(q=>q.key === key.slice(6)) ?? [];
    return {name,unit,model:true,rows};
  }
  const rows = unit?.report.questions ?? [];
  const type = /^(Inv|Reach|Live)_(.+)$/.exec(key);
  let matches = rows.filter(q=>q.id === key);
  if (type) matches = rows.filter(q=>q.kind === aliases[type[1]] && q.label === type[2]);
  if (key === "calculations") matches = rows.filter(q=>q.kind === "evaluation");
  return {name,unit,rows:matches,group:key === "calculations"};
}

function requirements(units,names,joint) {
  const explicit = new Set(names);
  for (const u of units) if (u.report.role==="calculation")
    for (const q of u.report.questions) explicit.add(q.id);
  for (const [i,unit] of units.entries()) if (unit.input.checks.length) {
    const prefix = i ? "peer/" : "";
    for (const {name} of unit.input.checks) explicit.add(prefix+"check/"+name);
    if (unit.report.sites) explicit.add(prefix+"calculations");
  }
  for (const {operation} of units[0].report.windows) {
    for (const key of ["window","before","safeUntil"]) explicit.add("issue/"+operation+"/"+key);
  }
  return [...explicit].map(name=>resolve(units,name,joint));
}

export function correspondenceFailures(model,prefix="") {
  const failures = [];
  function check(id,record) {
    if (record && !["matched","empty"].includes(record.status))
      failures.push({id:prefix+"model/"+id,reason:record.reason+" at decision "+record.decision});
  }
  for (const h of model?.histories ?? []) check("run-"+h.trace,h);
  for (const row of model?.transactions ?? []) {
    const id = "group-"+row.index;
    if (row.status === "mismatch") failures.push({id:prefix+"model/"+id,reason:row.reason});
    check(id,row.correspondence);
  }
  for (const [i,r] of (model?.races ?? []).entries()) {
    check("race-"+i+"/caller",r.callerPath);
    check("race-"+i+"/alarm",r.alarmPath);
  }
  for (const c of model?.cycles ?? []) check("cycle-"+c.index,c.correspondence);
  return failures;
}

// At a positive maximum, every command must contribute exactly once.
// Keep both sides of the count on the same subject and in the very
// same execution. An equally large sample from another run cannot help.
function witnessed(kernel,subject,proof,trace,field,total) {
  const logs = kernel.outbox?.histories.filter(h=>h.subject === subject && h.trace === trace) ?? [];
  if (logs.length !== 1) return false;
  const rows = logs[0].records.filter(r=>r.operation === proof.operation);
  const audited = new Set(kernel.theorems.map(t=>t.name));
  return rows.length === total && new Set(rows.map(r=>r.attemptId)).size === total &&
    rows.every(r=>r.mode === proof.mode && r[field] === 1 && r.theorems?.length === 2 &&
      r.theorems.every(name=>audited.has(name)));
}

// Pin an exact maximum, with a witness at the requested boundary.
// A model path with N commands alone cannot supply N adapter calls.
export function countRequirement(row,counter,peak,kernel,subject) {
  const issue = counter === "peak";
  const seen = issue ? row.observed : row.worker?.[counter];
  if (seen?.count > peak)
    return "Recorded "+seen.count+" "+(issue ? "commands" : counter)+" in run "+seen.trace;
  if (row.status !== "bounded") return "Command loop in the decision table";
  if (!issue) {
    if (row.kind !== "send") return "Local tickets do not use a remote adapter";
    if (!kernel) return "Requires --lean for the worker proof";
    const proof = kernel.workers?.find(w=>w.subject === subject && w.operation === row.operation);
    if (counter === "calls" && proof?.mode === "read") return "Recovery can hand off a read again";
    if (!proof?.[counter] || proof.limit !== row.limit || !kernel.theorems.some(t=>t.name === proof[counter]))
      return "Missing audited worker bound";
    if (peak && seen?.count === peak && row.limit === peak &&
        !witnessed(kernel,subject,proof,seen.trace,counter,peak)) return "Missing audited request histories";
  }
  if (row.limit !== peak) return "Table upper bound is "+row.limit;
  if (seen?.count !== peak)
    return issue ? "No matching SQLite count" : "No matching "+counter+" count in one execution";
}

function gate(units,names,joint,release,kernel) {
  const failures = [];
  function checkJoint(key,h) {
    if (h && h.status !== "matched") failures.push({id:"joint/"+key,reason:h.reason+" at cut "+h.cut});
  }
  for (const h of joint?.histories ?? []) checkJoint("run-"+h.trace,h);
  for (const c of joint?.cycles ?? []) checkJoint("cycle-"+c.index,c.correspondence);
  const selected = requirements(units,names,joint);
  if (release?.previous.temporal) {
    const previous = release.previous.temporal;
    for (const model of [...previous.prior,previous])
      failures.push(...correspondenceFailures(model,"upgrade/previous/"));
  }
  for (const {name,rows,group,model,peak,counter,unit,joint:combined} of selected) {
    if (name.startsWith("upgrade/")) {
      if (name === "upgrade/deferred" && release?.schema.status === "compatible" &&
          units[0].report.role === "standalone" && !release.restarts.fifo) {
        failures.push({id:name,reason:"Requires --temporal --fifo N"});
        continue;
      }
      const q = release?.checks.find(r=>r.id === name);
      if (q?.status !== (q?.kind === "sample" ? "matched" : "proved")) failures.push({id:name,reason:!release ? "Requires --upgrade-from" :
        q?.reason ?? (release.schema.status !== "compatible" ? "Incompatible schemas" : "Missing upgrade requirement")});
      continue;
    }
    if (combined && !joint) {
      failures.push({id:name,reason:"Requires --joint with --peer and --temporal"});
      continue;
    }
    if (!combined && (model || peak !== undefined) && !unit.report.temporal) {
      failures.push({id:name,reason:"Requires --temporal"});
      continue;
    }
    if (!rows.length || !group && rows.length !== 1) failures.push({id:name,reason:"Missing or ambiguous requirement"});
    for (const q of rows) {
      if (peak !== undefined) {
        const reason = countRequirement(q,counter,peak,kernel,units.indexOf(unit));
        if (reason) failures.push({id:name,reason});
        continue;
      }
      if (model) {
        if (q.status !== "holds" || !q.active) failures.push({id:name,reason:q.status});
        continue;
      }
      if (q.quantifier === "some" ? q.status === "reached" :
        q.status === "proved" && q.trigger === "sat" || group && q.status === "excluded") continue;
      failures.push({id:name,question:q.id,reason:q.status === "proved" ? "Unknown trigger" : q.status});
    }
  }
  for (const [i,{report:r}] of units.entries()) {
    const prefix = i ? "peer/" : "";
    failures.push(...correspondenceFailures(r.temporal,prefix));
    if (selected.length && !complete(r))
      failures.push({id:prefix+"source",reason:"Incomplete correspondence with source"});
    if (r.role==="calculation") continue;
    const start = r.questions.find(q=>q.id === "start");
    if ((selected.length && start?.status !== "reached") || start?.status === "excluded")
      failures.push({id:prefix+"start",reason:"No demonstrated initial commit"});
    for (const q of r.questions) {
      if (q.status === "conflict" || q.status === "refuted" && ["evaluation","invariant"].includes(q.kind))
        failures.push({id:prefix+q.id,reason:q.status});
    }
    for (const failure of r.pairedFailures ?? [])
      failures.push({id:(units[0].report.role === "worker" ? "" : "peer/")+"run-"+failure.trace,
        reason:failure.error.message});
    for (const t of r.traces ?? []) if (t.result === "failed")
      failures.push({id:prefix+"run-"+t.index,reason:t.error?.message ?? "Calculation failed"});
  }
  return {required:selected.map(x=>x.name),failures,
    status:failures.length ? "unverified" : selected.length ? "met" : "analyzed"};
}

const scope = [
  "Program proofs start fresh. Universal results range over the checked scalar projection of attempted decisions.",
  "Issue and reply checks include proposals that a later rule or transaction can veto.",
  "One or two local tickets. Linked replay uses synthetic replies. Publication controls check callback enforcement and rollback, assuming receipt truth.",
  "Only concrete replays establish reachability. Absence of a replay is inconclusive.",
  "Source agreement on successful reads does not establish totality of public views.",
  "Each endpoint has its own model/. Only model/fair/ adds explicit local answer and remote reply fairness.",
  "A model/ result applies to its finite schedule. No guarantee of deployed progress, migration, external effects or authority."
];

export async function review(compiler,file,options={}) {
  const {peer,out,required=[]} = options;
  const report = {schema:"gamma-core/1",scope,node:process.version,subjects:[],
    required,failures:[],status:"unverified"};
  let stage = "inventory",created = false;
  try {
    if (out) { mkdirSync(out,{mode:0o700}); created = true; }
    report.profile = profile(options);
    if (options.joint && !(peer && options.temporal)) throw Error("--joint needs --peer and --temporal");
    const units = [structural(compiler,file,options)];
    if (peer) units.push(structural(compiler,peer));
    report.subjects.push(...units.map(u=>u.report));
    if (units.some(u=>u.report.role==="calculation")) {
      report.scope = [
        "Local integer induction over immutable validated inputs. Entry, body and exit need satisfiable premises.",
        "Assumes the host value checks, adjacent order test, arithmetic and list primitives implement their definitions.",
        "No bound on time or memory consumption. Proof-only arithmetic uses mathematical integers."
      ];
      if (peer || options.temporal || options.upgradeFrom || options.lean)
        throw Error("Machine options do not apply to a local calculation");
    }
    for (const [i,u] of units.entries()) {
      if (out) {
        u.out = i ? join(out,"peer") : out;
        if (i) mkdirSync(u.out,{mode:0o700});
      }
      prepare(u,units[1-i]);
      archiveProgram(u);
    }
    stage = "certification";
    for (const u of units) certify(u,u.out);
    stage = "binding";
    for (const u of units) await bind(compiler,u);
    let old;
    if (options.upgradeFrom) {
      stage = "upgrade";
      old = await previousProgram(compiler,options.upgradeFrom,out);
      report.upgrade = await upgrade(compiler,old,units[0],units[1],report.profile.schedule);
    }
    stage = "replay";
    if (options.temporal) for (const u of units) u.histories = [];
    const byRole = Object.fromEntries(units.map(u=>[u.report.role,u]));
    if (peer) {
      if (options.lean) byRole.worker.queueRuns = [];
      if (options.joint) byRole.worker.jointRuns = [];
      const ids = requirements(units,required).filter(r=>r.unit === byRole.worker).flatMap(r=>r.rows.map(q=>q.id));
      await demonstratePair(byRole.task,byRole.worker,byRole.worker.out,new Set(ids));
    } else if (units[0].report.role === "standalone") {
      const ids = requirements(units,required).flatMap(r=>r.rows.map(q=>q.id));
      await demonstrate(units[0],out,new Set(ids));
    } else if (units[0].report.role!=="calculation") {
      units[0].report.replayGap = "A local replay needs --peer with the other endpoint";
    }
    if (options.temporal) {
      stage = "temporal";
      if (units.some(u=>!complete(u.report))) throw Error("Incomplete source correspondence for temporal model");
      if (units[0].report.role === "task" && !peer) throw Error("Missing --peer with the local worker");
      if (options.fifo) {
        const {plan} = units[0].input.graph;
        const {deferred} = plan.replySchema;
        if (peer || !deferred.length || !deferred.every(([,event])=>plan.callers.includes(event)))
          throw Error("FIFO requires a standalone program with deferred caller inputs");
      }
      const workerGoals = requirements(units,required).filter(r=>["calls","settlements"].includes(r.counter));
      for (const [i,u] of units.entries()) {
        const goals = workerGoals.filter(r=>r.unit === u);
        u.report.temporal = await temporal(u,u.out,{ordered:options.monotone,peer:units[1-i],fifo:options.fifo,goals});
      }
    }
    if (options.joint) {
      stage = "joint";
      report.joint = await jointReview(byRole.task,byRole.worker,out,report.profile.schedule);
    }
    if (options.temporal) {
      stage = "counts";
      for (const u of units) compareCounts(u,u.report.temporal.bounds);
    }
    if (options.lean) {
      stage = "lean";
      report.kernel = checkProtocol(units,out,report.joint);
    }
    stage = "inputs";
    checkInputs(compiler,old ? [...units,old] : units,options,report.profile);
    stage = "gate";
    Object.assign(report,gate(units,required,report.joint,report.upgrade,report.kernel));
    report.completed = true;
  } catch (e) {
    const reason = (e.stderr?.toString().trim() || e.message).slice(0,600);
    report.failures.push({id:stage,reason});
    for (const u of report.subjects) for (const q of u.questions)
      if (q.reason === "Awaiting verification") q.reason = stage+" failed: "+reason;
  }
  if (created) writeFileSync(join(out,"report.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
  return report;
}

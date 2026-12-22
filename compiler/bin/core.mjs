#!/usr/bin/env node
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireThat } from "./model/load.mjs";
import { complete } from "./core/analysis.mjs";
import { recheck } from "./core/archive.mjs";
import { review } from "./core/review.mjs";

export function parse(args,ci=false) {
  const opts = {required:[],fixed:[]};
  const seen = new Set();
  for (let i=0;i<args.length;i++) {
    const arg = args[i];
    if (ci && arg === "--test") {
      const file = args[++i];
      requireThat(!opts.test && file && !file.startsWith("--"),"Expected one --test FILE");
      opts.test = file;
      continue;
    }
    requireThat(["--core","--json","--lean","--temporal","--joint","--monotone-time","--fifo","--peer","--upgrade-from","--policy","--require","--fixed-window","--out","--recheck"].includes(arg),
      "Unknown --core option "+arg);
    if (!["--require","--fixed-window"].includes(arg)) requireThat(!seen.has(arg),"Repeated "+arg);
    seen.add(arg);
    if (arg === "--core" || arg === "--json") continue;
    if (arg === "--lean") { opts.lean = true; continue; }
    if (arg === "--joint") { opts.joint = true; continue; }
    if (arg === "--temporal") { opts.temporal = true; continue; }
    if (arg === "--monotone-time") { opts.monotone = true; continue; }
    const value = args[++i];
    requireThat(value && !value.startsWith("--"),"Missing value for "+arg);
    if (arg === "--fifo") {
      requireThat(/^[1-4]$/.test(value),"--fifo expects an integer from 1 to 4");
      opts.fifo = Number(value);
    } else if (arg === "--require") opts.required.push(value);
    else if (arg === "--fixed-window") opts.fixed.push(value);
    else if (arg === "--upgrade-from") opts.upgradeFrom = value;
    else opts[arg.slice(2)] = value;
  }
  if (ci && (opts.joint || opts.monotone || opts.fifo)) opts.temporal = true;
  requireThat(ci || seen.has("--core"),"Expected gamma verify FILE --core");
  requireThat(!opts.joint || opts.peer && opts.temporal,"--joint needs --peer and --temporal");
  requireThat(ci || !opts.lean || opts.peer || opts.temporal,"--lean needs --peer or --temporal");
  requireThat(!opts.monotone || opts.temporal,"--monotone-time needs --temporal");
  requireThat(!opts.fifo || opts.temporal,"--fifo needs --temporal");
  requireThat(!opts.recheck || !opts.out,"Choose one of --out and --recheck");
  return opts;
}

function result(q) {
  const observed = q.executions?.[0];
  let where = q.line ? (q.spec ? " spec L" : " L")+q.line : "";
  if (observed) {
    where += " · "+observed.stage+" · "+(observed.owner ? observed.owner+" " : "")+"run "+observed.trace;
    if (observed.caller) where += " · caller "+observed.caller;
  }
  if (q.reason) where += " · "+q.reason;
  return q.status.toUpperCase()+"  "+q.id+where;
}

function showRaces(lines,rows) {
  if (!rows.length) return;
  const replayed = rows.filter(r=>r.status === "replayed");
  const groups = new Map();
  function result(x) { return x.state+(x.issued.length ? " + "+x.issued.join(", ") : ""); }
  for (const r of replayed) {
    if (!r.differs) continue;
    const a = result(r.callerFirst), b = result(r.alarmFirst);
    const text = r.from+" · "+r.caller+" first → "+a+" · "+r.timer+" first → "+b+
      (a === b ? " · different stored values" : "");
    if (!groups.has(text)) groups.set(text,new Set());
    groups.get(text).add(r.offsetMs === 0 ? "due" : "+"+r.offsetMs+"ms");
  }
  lines.push("    Timer order · "+replayed.length+"/"+rows.length+" samples replayed both ways in SQLite");
  for (const [text,offsets] of groups) lines.push("      "+text+" ("+[...offsets].join(", ")+")");
}

function showGroups(lines,rows) {
  if (!rows.length) return;
  const observed = rows.filter(r=>r.status === "replayed");
  lines.push("    SQLite FIFO · "+observed.length+"/"+rows.length+
    " paths checked for order, visibility, rollback and reopen");
  const reported = new Set();
  for (const g of observed) for (const d of g.differences) {
    if (reported.has(d.key)) continue;
    reported.add(d.key);
    const outcome = d.unansweredCommit ? "unanswered in the committed history" :
      "unanswered between decisions";
    lines.push("      "+d.key+" · "+outcome+" · group "+g.index+" ended in "+g.end,
      "        Queued "+g.arrivals.join(" → ")+". "+g.release+" ran "+g.states.join(" → ")+
      " in one commit (revision "+g.before+" → "+g.after+").");
  }
}

function showJoint(lines,joint) {
  const {nodes,edges} = joint.results[0].graph;
  lines.push("","  TLC · "+joint.operation+" · two callers and one worker · "+nodes+" states · "+edges+" transitions",
    "    "+joint.scheduler,
    "    Drain means every posted ticket eventually gets its own answer.");
  for (const h of joint.histories) if (h.status === "matched")
    lines.push("    SQLite run "+h.trace+" · "+h.decisions+" decisions in "+h.commits.length+
      " commits · "+h.work.length+" worker actions · "+h.publications+" answered · "+h.rollbacks+" rolled back");
  let extra = false;
  for (const q of joint.results) {
    if (q.service && !extra) {
      extra = true;
      lines.push("    "+joint.service,"    This can exclude lost writes. Check whether a receipt can really become available.");
    }
    lines.push("    "+q.status.toUpperCase()+"  joint/"+q.key+" · "+q.active+" trigger states");
    if (!q.trace) continue;
    const loop = q.trace.slice(q.loop);
    const steps = loop.map((s,i)=>{
      const next = loop[(i+1)%loop.length];
      if (s.declined !== next.declined) return "publication declined";
      if (!s.actor) return s.next;
      const actor = s.actor === "worker" ? next.worker : next.tasks[Number(s.actor.at(-1))-1];
      return s.actor+" "+(actor?.event ?? s.action);
    });
    lines.push("      Queue ["+loop[0].queue.join(", ")+"] · "+steps.slice(0,8).join(" → ")+(steps.length>8 ? " …" : ""));
  }
  for (const c of joint.cycles) {
    const detail = c.status === "replayed" ? c.count+" turns replayed · "+c.waiting+" waiting after reopen" :
      c.status === "prefix" ? "prefix replayed" : c.status+" · "+c.reason;
    lines.push("    Shared decision replay · "+c.claims.join(", ")+" · "+detail);
  }
}

function summary(report,out) {
  const lines = ["Gamma verification core · "+report.status.toUpperCase()+
    (report.status === "met" ? " requested checks only" : "")];
  if (report.recheck) {
    const r = report.recheck;
    lines.push(r.status === "reproduced" ?
      "  Reproduced "+r.files+" evidence files · report "+r.digest.slice(0,16) :
      "  Archive "+r.status+" · fresh results below");
  }
  for (const f of report.failures.slice(0,8)) lines.push("  "+(f.question ?? f.id)+" · "+f.reason);
  if (report.failures.length > 8) lines.push("  "+(report.failures.length-8)+" more failures in the report");
  if (report.kernel) {
    const {queues,bounds,theorems} = report.kernel;
    lines.push("  Lean · "+theorems.length+" audited theorems");
    if (bounds.length) lines.push("    "+bounds.length+" upper bounds on command counts in the decision tables");
    if (report.kernel.workers?.length)
      lines.push("    Worker model · one handoff at most per write · reads can be reclaimed · external effects outside this bound");
    const logs = report.kernel.outbox;
    if (logs) lines.push("    SQLite replay · "+logs.attempts+" request histories across "+logs.histories.length+
      " runs · stale replies excluded in the worker model");
    if (report.kernel.wakes) lines.push("    Scheduler · earliest eligible work on "+
      report.kernel.wakes.cuts+" fixed snapshots · "+report.kernel.wakes.projections+" distinct proofs");
    if (report.kernel.requests)
      lines.push("    Live requests · abstract list and stored prefix · selection, retirement and issue");
    if (queues.length) lines.push("    "+queues.length+(queues.length === 1 ? " queue history · " : " queue histories · ")+
      queues.reduce((n,q)=>n+q.published,0)+" published · "+queues.reduce((n,q)=>n+q.rollbacks,0)+
      " rolled back · assumes the evidence callback");
  }
  for (const u of report.subjects) {
    const rows = u.questions;
    if (u.role==="calculation") {
      lines.push("","  "+u.file+" · integer loop induction");
      for (const q of rows) lines.push("    "+q.id+" · "+q.status+" · L"+q.lines.join(", L"));
      continue;
    }
    lines.push("","  "+u.file+" · "+u.transitions+" transitions · "+u.sites+" calculation sites");
    for (const q of rows.filter(q=>q.status === "refuted" || q.status === "conflict")) {
      lines.push("    "+result(q));
      const finding = q.executions?.[0];
      const t = u.traces?.[finding?.trace];
      if (finding?.decision) {
        const {decision,from,event,state,atoms=[],automatic} = finding;
        const steps = [from,event,state].filter(Boolean);
        lines.push("      Decision "+decision+(automatic ? " (automatic)" : "")+" · "+steps.join(" → "));
        if (q.kind === "stable" && finding.firstDecision) {
          const tickets = finding.remaining ? " · remaining tickets "+finding.remaining.join(" → ") : "";
          const scope = q.scope === "ticket" ? "while the same ticket is first" : "across one instance";
          lines.push("      Inferred "+scope+" · compared with decision "+finding.firstDecision+tickets);
        }
        const totals = new Map(atoms.filter(a=>a.term[0] === "sent").map(a=>[a.term[1],a.observed]));
        if (totals.size) lines.push("      Committed by then · "+[...totals].map(([k,n])=>k+" × "+n).join(", "));
      } else if (t?.state) lines.push("      "+t.state+" · "+
        Object.entries(t.counts).map(([k,n])=>k+" × "+n).join(", "));
    }
    if (u.wakes?.length) {
      const total = key=>u.wakes.reduce((n,w)=>n+(w[key] ?? w.counts[key]),0);
      lines.push("    Scheduler · "+total("cuts")+" SQLite snapshots · "+total("RunnableNow")+
        " ready · "+total("DueAt")+" due later · "+total("Blocked")+" blocked");
    }
    if (u.publications) lines.push("    SQLite · "+u.publications.length+
      " publications checked with approval, duplicate reply, refusal and interrupted caller update"+
      " · synthetic replies, receipt truth assumed");
    const learned = u.discovery?.changes ?? [];
    if (learned.length) lines.push("    Rechecked state relationships · "+learned.length+" stronger results");
    for (const q of rows.filter(q=>q.kind==="stateInvariant" || q.kind==="postcondition"))
      lines.push("    "+result(q));
    const calculations = rows.filter(q=>q.kind === "evaluation");
    if (calculations.length) {
      const count = status=>calculations.filter(q=>q.status === status).length;
      const conditions = calculations.filter(q=>q.status === "conditional");
      const clocks = conditions.filter(q=>q.marginMs).length;
      lines.push("    Calculations · "+count("proved")+" proved · "+count("excluded")+" excluded · "+
        conditions.length+" conditional ("+clocks+" clock, "+(conditions.length-clocks)+" text) · "+
        (count("possible")+count("open"))+" unresolved");
    }
    for (const [kind,status,title] of [
      ["invariant","proved","invariants proved"],["witness","reached","witnesses replayed"],
      ["enforce","proved","exchange rules proved on proposals"],["batch","proved","queue checks proved"],
      ["copy","proved","whole-value copies proved"]
    ]) {
      const group = rows.filter(q=>q.kind === kind && q.quantifier === (kind === "witness" ? "some" : "every") &&
        !(kind === "enforce" && q.reply && q.id.startsWith("exchange/")));
      if (group.length) lines.push("    "+group.filter(q=>q.status === status).length+"/"+group.length+" "+title);
    }
    for (const q of rows.filter(q=>["invariant","witness","before","window","batch","copy"].includes(q.kind) &&
        ["possible","open","excluded"].includes(q.status))) lines.push("    "+result(q));
    const scope = u === report.subjects[0] ? "" : "peer/";
    for (const q of rows.filter(q=>q.kind === "repeat" &&
        (q.scope === "ticket" || report.required.includes(scope+q.id)))) {
      const fields = rows.filter(f=>f.scope === q.scope && f.operation === q.operation && f.kind === "stable");
      const e = q.executions?.[0];
      const repeated = q.status === "reached" ? "outbox attempts "+e.attempts.join(" and ")+" in run "+e.trace :
        q.status === "excluded" ? "repetition excluded" : "no committed repetition demonstrated";
      let summary = q.operation+(q.scope === "ticket" ? " while the same ticket is first" : "")+" · "+repeated;
      if (q.status !== "excluded" && fields.length)
        summary += " · "+fields.filter(f=>f.status === "proved").length+"/"+fields.length+" fields proved stable";
      lines.push("    "+summary);
    }
    for (const e of u.delivery ?? [])
      lines.push("    Checked on delivery of "+e.event+" · "+e.rules.join(", ")+" · sender compliance open");
    const temporal = rows.filter(q=>q.kind === "liveness");
    if (temporal.length) lines.push("    Open beyond a model · "+temporal.map(q=>q.label).join(", "));
    if (u.temporal) {
      const {results,time,bounds} = u.temporal;
      if (bounds.length) lines.push("    Commands per instance · decision table and reopened SQLite samples");
      for (const r of bounds) {
        const note = r.status === "cycle" ? "loop in model" : "at most "+r.limit;
        const sample = r.observed ? " · saw "+r.observed.count+" in run "+r.observed.trace : "";
        lines.push("      "+r.operation+" · "+note+sample);
        const worker = report.kernel?.workers?.find(w=>w.subject === report.subjects.indexOf(u) && w.operation === r.operation);
        if (worker) lines.push("        Worker · ≤ "+worker.limit+" settlements · "+
          (worker.calls ? "≤ "+worker.limit+" adapter calls" : "read adapter calls open"));
        if (r.worker) lines.push("        Largest samples · "+r.worker.claims.count+" claimed · "+
          r.worker.calls.count+" handed off · "+r.worker.settlements.count+" settled");
      }
      const {nodes,edges} = results[0].graph;
      lines.push("    TLC · finite model · "+time+" · "+nodes+" states · "+edges+" transitions",
        "      Assumes eventual host stability and weak fairness of clock and worker actions");
      const prefix = u === report.subjects[0] ? "model/" : "peer/model/";
      for (const {state,event} of u.temporal.fairReplies ?? [])
        lines.push("      Only "+prefix+"fair/ assumes eventual "+event+" while continuously eligible in "+state);
      if (u.temporal.local) {
        const {operation,fair} = u.temporal.local;
        lines.push("      "+operation+" may wait forever. Drain means leaving the local wait.");
        if (fair) lines.push("      Only "+prefix+"fair/ assumes weak fairness of the "+operation+" answer");
      } else if (u.role === "worker") lines.push("      Drain means answering the assigned batch.");
      if (u.temporal.fifo) lines.push("      FIFO up to "+u.temporal.fifo+
        " deferred callers. committed/ observes only complete transactions.");
      for (const pass of u.temporal.prior) {
        const split = pass.separation.find(s=>s.splits);
        lines.push("      Refined "+split.claim+" · proved a "+split.rows.length+"-decision path impossible · "+
          split.splits.length+" predicates retained");
      }
      for (const q of results) {
        lines.push("      "+q.status.toUpperCase()+"  "+prefix+q.key+" · "+q.active+" trigger states");
        if (q.trace) {
          const loop = q.trace.slice(q.loop);
          const steps = loop.map((s,i)=>{
            if (/^(Caller|Alarm|Settle|Answer)/.test(s.next)) return loop[(i+1)%loop.length].event ?? s.next;
            if (s.next.startsWith("Defer(")) return "queue "+loop[(i+1)%loop.length].inbox.at(-1);
            if (s.next === "Replay") return "replay "+loop[(i+1)%loop.length].event;
            return s.next.replace(/\((\d+)\)/,(_,n)=>" "+u.temporal.operations[n-1]);
          });
          lines.push("        Loop in "+loop[0].state+" · "+steps.slice(0,8).join(" → ")+(steps.length>8 ? " …" : ""));
        }
      }
      const histories = u.temporal.histories.filter(h=>h.status === "matched");
      if (histories.length) lines.push("      Matched "+histories.length+" SQLite histories · "+
        histories.reduce((n,h)=>n+h.decisions,0)+" decisions · "+
        histories.reduce((n,h)=>n+h.work.length,0)+" worker actions");
      for (const c of u.temporal.cycles) {
        const note = c.divergence ? "differs at decision "+c.divergence.decision+" · "+c.divergence.field :
          c.status === "prefix" ? c.state+" · "+(c.blocked ?
          "blocked before and after reopen" : c.terminal ? "reached terminal" : "reached prefix only") : c.status === "replayed" ?
          c.count+" turns · "+c.decisions+" commits · "+c.elapsedMs+"ms · "+c.state+
          (c.waiting === undefined ? "" : " · "+c.waiting+" waiting")+
          (c.adapterUncertainty ? " · "+c.adapterUncertainty+" uncertain adapter replies" : "") :
          c.status+" · "+c.reason;
        lines.push("      Decision replay · "+c.claims.join(", ")+" · "+note+(c.deferred ? " · "+c.deferred+" deferred in "+c.groups+" groups · "+c.remaining+" left" : ""));
      }
      showGroups(lines,u.temporal.transactions);
      showRaces(lines,u.temporal.races);
    }
    for (const t of u.traces ?? []) if (t.kind === "pair")
      lines.push("    Run "+t.index+" · "+(t.gap ?? (t.published+" published · "+t.waiting+" waiting"+
        (t.failed ? " · "+t.failed+" calculation failed" : t.refused ? " · stopped by "+t.refused : "")))+
        " · synthetic evidence");
    if (!complete(u)) lines.push("    Source correspondence is incomplete");
    if (u.replayGap) lines.push("    "+u.replayGap);
  }
  if (report.upgrade) {
    const {previous,versions,checks,admission} = report.upgrade;
    lines.push("","  Upgrade from "+previous.file+" · v"+versions.join(" → v"));
    for (const q of checks)
      lines.push("    "+q.status.toUpperCase()+"  "+q.id+
        (q.kind === "sample" ? " · "+q.count+" sampled restart"+(q.count === 1 ? "" : "s") : "")+(q.reason ? " · "+q.reason : ""));
    for (const arm of report.upgrade.commits?.arms ?? []) {
      if (arm.basis === "induction")
        lines.push("      "+arm.tag+" · the old program can only save values the migration preserves");
      if (arm.basis === "unreachable")
        lines.push("      "+arm.tag+" · excluded from fresh runs of the old program");
    }
    for (const q of admission?.checks ?? [])
      lines.push("      "+q.id+" · "+(q.basis ?? q.reason));
    for (const {name,id} of admission?.removed ?? [])
      lines.push("      Earlier guard name missing · "+id+" · "+name);
    if (previous.role === "standalone") {
      const {samples} = report.upgrade.restarts ?? {};
      if (samples?.length) {
        const points = samples.reduce((n,s)=>n+s.points,0);
        const extra = previous.traces?.filter(t=>t.migration).length;
        const queued = samples.flatMap(s=>s.cuts).filter(c=>c.queued);
        const released = queued.filter(c=>c.released && c.status === "matched");
        lines.push("    Earlier build · "+samples.length+" runs · "+points+" SQLite checkpoints"+
          (previous.temporal ? " · includes schedule search" : "")+
          (extra ? " · "+extra+" from migration search" : ""));
        if (queued.length) lines.push("    Saved queue · "+released.length+" matched continuations released earlier inputs"+
          (released.length ? " · up to "+Math.max(...released.map(c=>c.released))+" verified in one continuation" : ""));
      }
      lines.push("    Decision equality excludes enforcement. Restarts use earlier inputs and synthetic adapters.");
    } else lines.push("    Decision equality excludes enforcement. Acceptance covers earlier proposals under the stated peer.");
  }
  if (report.joint) showJoint(lines,report.joint);
  lines.push("");
  if (report.required.length) lines.push("Requested · "+report.required.join(", "));
  if (report.subjects[0]?.role==="calculation") lines.push(...report.scope);
  else lines.push("Program proofs start fresh. Model results apply to the stated schedule. External effects need separate evidence.");
  if (report.recheck) lines.push("The original evidence directory was read only.");
  else if (!out) lines.push("Use --json for every question or --out NEW_DIR for evidence.");
  else if (report.subjects.length) lines.push("Evidence in "+join(out,"report.json"));
  return lines.join("\n");
}

async function main() {
  const [compiler,file,...args] = process.argv.slice(2);
  const json = args.includes("--json");
  try {
    const opts = parse(args);
    const report = await (opts.recheck ? recheck : review)(compiler,file,opts);
    console.log(json ? JSON.stringify(report) : summary(report,opts.out));
    if (report.status === "unverified") process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({status:"unverified",error:error.message}));
    else console.error("gamma verify --core · "+error.message);
    process.exitCode = 2;
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) await main();

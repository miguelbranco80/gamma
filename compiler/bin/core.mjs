#!/usr/bin/env node
import { join } from "node:path";
import { requireThat } from "./model/load.mjs";
import { complete } from "./core/analysis.mjs";
import { review } from "./core/review.mjs";

function parse(args) {
  const opts = {required:[],fixed:[]};
  const seen = new Set();
  for (let i=0;i<args.length;i++) {
    const arg = args[i];
    requireThat(["--core","--json","--peer","--policy","--require","--fixed-window","--out"].includes(arg),
      "Unknown --core option "+arg);
    if (!["--require","--fixed-window"].includes(arg)) requireThat(!seen.has(arg),"Repeated "+arg);
    seen.add(arg);
    if (arg === "--core" || arg === "--json") continue;
    const value = args[++i];
    requireThat(value && !value.startsWith("--"),"Missing value for "+arg);
    if (arg === "--require") opts.required.push(value);
    else if (arg === "--fixed-window") opts.fixed.push(value);
    else opts[arg.slice(2)] = value;
  }
  requireThat(seen.has("--core"),"Expected gamma verify FILE --core");
  return opts;
}

function result(q) {
  const observed = q.executions?.[0];
  let where = q.line ? " L"+q.line : "";
  if (observed) where += " · "+observed.stage+" · run "+observed.trace;
  if (q.reason) where += " · "+q.reason;
  return q.status.toUpperCase()+"  "+q.id+where;
}

function summary(report,out) {
  const lines = ["Gamma verification core · "+report.status.toUpperCase()+
    (report.status === "met" ? " requested checks only" : "")];
  for (const f of report.failures.slice(0,8)) lines.push("  "+(f.question ?? f.id)+" · "+f.reason);
  if (report.failures.length > 8) lines.push("  "+(report.failures.length-8)+" more failures in the report");
  for (const u of report.subjects) {
    const rows = u.questions;
    lines.push("","  "+u.file+" · "+u.transitions+" transitions · "+u.sites+" calculation sites");
    for (const q of rows.filter(q=>q.status === "refuted" || q.status === "conflict")) {
      lines.push("    "+result(q));
      const t = u.traces?.[q.executions?.[0]?.trace];
      if (t?.state) lines.push("      "+t.state+" · "+
        Object.entries(t.counts).map(([k,n])=>k+" × "+n).join(", "));
    }
    const learned = u.discovery?.changes ?? [];
    if (learned.length) lines.push("    Rechecked state relationships · "+learned.length+" stronger results");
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
      const group = rows.filter(q=>q.kind === kind && q.quantifier === (kind === "witness" ? "some" : "every"));
      if (group.length) lines.push("    "+group.filter(q=>q.status === status).length+"/"+group.length+" "+title);
    }
    for (const q of rows.filter(q=>["invariant","witness","before","window","batch","copy"].includes(q.kind) &&
        ["possible","open","excluded"].includes(q.status))) lines.push("    "+result(q));
    const temporal = rows.filter(q=>q.kind === "liveness");
    if (temporal.length) lines.push("    Open temporal questions · "+temporal.map(q=>q.label).join(", "));
    for (const t of u.traces ?? []) if (t.kind === "pair")
      lines.push("    Run "+t.index+" · "+(t.gap ?? (t.published+" published · "+t.waiting+" waiting"+
        (t.refused ? " · stopped by "+t.refused : "")))+" · synthetic evidence");
    if (!complete(u)) lines.push("    Source correspondence is incomplete");
    if (u.replayGap) lines.push("    "+u.replayGap);
  }
  lines.push("");
  if (report.required.length) lines.push("Requested · "+report.required.join(", "));
  lines.push("Fresh instances only. TLC, external effects and eventual progress need separate checks.");
  if (!out) lines.push("Use --json for every question or --out NEW_DIR for evidence.");
  else if (report.subjects.length) lines.push("Evidence in "+join(out,"report.json"));
  return lines.join("\n");
}

const [compiler,file,...args] = process.argv.slice(2);
const json = args.includes("--json");
try {
  const opts = parse(args);
  const report = await review(compiler,file,opts);
  console.log(json ? JSON.stringify(report) : summary(report,opts.out));
  if (report.status === "unverified") process.exitCode = 1;
} catch (error) {
  if (json) console.log(JSON.stringify({status:"unverified",error:error.message}));
  else console.error("gamma verify --core · "+error.message);
  process.exitCode = 2;
}

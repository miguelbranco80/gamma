// Inspection and comparison have distinct scopes. Never turn the absence
// of a sampled difference into an equivalence or a deployment decision.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { upgrade } from "./model/upgrade.mjs";
import { migrationHistory } from "./model/migration-history.mjs";
import { brief,decisions } from "./model/brief.mjs";
import { recoverySummary } from "./model/recovery-text.mjs";
import { inspect } from "./core/load.mjs";
import { review } from "./core/review.mjs";
import { owner,checkOwner } from "./core/owner.mjs";
import { declarationChanges,commitDeclarations } from "./model/declared.mjs";
import { hash, requireThat, same } from "./model/load.mjs";

const [compiler,...args] = process.argv.slice(2);
const codes = {analyzed:0, preserved:0, review:1, failed:1, changed:1, invalid:1, incompatible:1, unverified:2};
const report = {schema:2,status:"unverified",evidence:{},assumptions:[],boundaries:[]};
const e = report.evidence;

function run(command,args,codes) {
  const p = spawnSync(compiler,[command,...args,"--json"],{encoding:"utf8",timeout:120000,maxBuffer:64<<20});
  if (p.error) throw p.error;
  requireThat(!p.signal && p.stdout.trim(), p.stderr || "Incomplete gamma "+command);
  const result = JSON.parse(p.stdout);
  requireThat(Object.hasOwn(codes,result.status) && p.status === codes[result.status], "Unexpected exit from gamma "+command);
  return result;
}

function snapshot(file) {
  const {identity,declarations,checks,graph} = inspect(compiler,file);
  const items = [...declarations,...commitDeclarations({commitChecks:checks}).items];
  return {identity,digest:hash(graph.plan.source),items};
}

async function current(file,peer,out) {
  const opts = {peer,out:out && join(out,"core"),required:[]};
  const units = owner(compiler,file,opts,report);
  const c = e.core = await review(compiler,file,opts);
  checkOwner(units,c);
  e.currentChecks = {status:c.status,failures:c.failures,required:c.required};
  if (!c.completed && c.failures.some(f=>f.id==="temporal")) return "unverified";
  if (!c.completed || c.failures.some(f=>f.reason === "refuted" && f.id.startsWith("Inv_"))) {
    report.error = c.failures[0]?.reason;
    return "failed";
  }
  return c.status === "unverified" ? "unverified" : "analyzed";
}

async function compare(files,out,peer) {
  report.scope = "Fresh decisions and views with guards. Use gamma ci for owner claims and --upgrade-from for saved instances.";
  e.compatibility = run("compat",files,{compatible:0,incompatible:1,invalid:1,unverified:2});
  if (e.compatibility.status === "invalid") return "invalid";
  const before = files.map(snapshot);
  const options = name => out ? ["--out",join(out,name)] : [];
  e.proof = run("refine",[...files,...options("proof")],{proved:0,changed:1,unverified:2});
  if (e.proof.status !== "proved") {
    e.search = run("compare",[...files,"--enforced",...options("search")],{sampled:0,changed:1,unverified:2});
  }
  const [a,b] = e.compatibility.versions;
  if (a !== b && e.compatibility.status === "compatible") {
    e.upgrade = await upgrade(compiler,files);
    e.migrationHistory = await migrationHistory(compiler,files,e);
  }
  requireThat(same(before,files.map(snapshot)),"Program or specification changed during comparison");
  e.inputs = before;
  report.changes = declarationChanges(...before);
  e.sameRequirements = !report.changes.length;
  // Keep migration evidence visible even if a second, independent
  // obligation needs the other participant or another model.
  const incoming = e.proof.incomingMigration;
  if (a===b && e.proof.status==="proved" && !["none","matched"].includes(incoming?.status))
    report.blocked = "Check existing migration into v"+b+". "+(incoming?.reason ?? "No evidence.");
  if (before[1].items.length || peer) {
    const status = await current(files[1],peer,out);
    if (status !== "analyzed") return status;
    requireThat(same(before[1].identity,e.core.subjects[0].input),"Different inputs during owner check");
  }
  if (e.compatibility.status === "incompatible") return "incompatible";
  if (e.upgrade?.change?.replayed || e.migrationHistory?.change?.replayed) return "changed";
  const diff = [e.search,e.proof].find(x=>x?.status==="changed" && x.change?.replayed === true);
  if (diff) {
    requireThat(diff.enforcement === "included","Replay omitted runtime checks");
    return "changed";
  }
  if (e.compatibility.status !== "compatible") return e.compatibility.status;
  if (a !== b && !(e.upgrade?.status === "sampled" && e.proof.migration?.status === "proved"))
    report.blocked = e.upgrade?.error ?? e.proof.migration?.reason ?? "No checked migration.";
  else if (!e.sameRequirements) return "review";
  else if (e.proof.status !== "proved") report.blocked = e.proof.error ?? "No equivalence proof.";
  else if (!report.blocked && e.proof.enforcement === "included" && e.proof.proven.includes("freshDecisionEquivalence")) return "preserved";
  return "unverified";
}

let out;
try {
  const {values,positionals:files} = parseArgs({args,allowPositionals:true,options:{
    brief:{type:"boolean"},decisions:{type:"boolean"},recover:{type:"boolean"},
    json:{type:"boolean"},out:{type:"string"},peer:{type:"string"}
  }});
  requireThat([1,2].includes(files.length),
    "Use gamma review FILE [--peer PEER] or gamma review BEFORE AFTER");
  report.files = files;
  const {peer} = values;
  out = values.out;
  requireThat(!values.decisions || files.length===1 && !values.recover && !values.brief,
    "Use --decisions with one file. Omit --brief and --recover.");
  if (out !== undefined) mkdirSync(out,{mode:0o700});
  if (files.length === 2) report.status = await compare(files,out,peer);
  else {
    report.scope = "Program declarations only. Run gamma ci for scenarios, external policies and release requirements.";
    report.status = await current(files[0],peer,out);
  }
  if (values.recover) {
    e.recovery = run("recover",[files.at(-1),...peer ? ["--peer",peer] : []],
      {sampled:0,unsupported:1,invalid:1,failed:1});
    if (e.recovery.status !== "sampled") {
      report.blocked = e.recovery.message ?? "Incomplete recovery experiment";
      report.status = e.recovery.status === "failed" ? "failed" : "unverified";
    }
  }
  if (out) writeFileSync(join(out,"report.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
} catch (error) {
  report.status = "unverified";
  report.error = error.stderr?.toString().trim() || error.message;
  if (error.status === 1 && error.stderr) report.status = /error\[E\d+\]/.test(report.error) ? "invalid" : "failed";
}

if (args.includes("--json")) console.log(JSON.stringify(report));
else {
  console.log(args.includes("--decisions") ? decisions(report) : brief(report,out));
  if (e.recovery) recoverySummary(e.recovery);
}
process.exitCode = codes[report.status];

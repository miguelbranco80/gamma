// Separate release questions for one changing endpoint. A schema
// comparison alone never authorizes claims about old data or actions.
import { spawnSync } from "node:child_process";
import { mkdirSync,writeFileSync } from "node:fs";
import { basename,join } from "node:path";
import { requireThat,same } from "../model/load.mjs";
import { acceptance } from "./acceptance.mjs";
import { complete,structural,prepare,certify,validateSource } from "./analysis.mjs";
import { bind } from "./evidence.mjs";
import { commitCheck,commitFrames,recordFrames } from "./frames.mjs";
import { archiveProgram } from "./identity.mjs";
import { livePair,sampleChecks } from "./upgrade-live.mjs";
import { liveStandalone,standaloneChecks } from "./restart-standalone.mjs";

function run(compiler,args,codes) {
  const child = spawnSync(compiler,args,{encoding:"utf8",timeout:60000,maxBuffer:16<<20});
  if (child.error) throw child.error;
  requireThat(!child.stderr.trim(),child.stderr.trim());
  const result = JSON.parse(child.stdout);
  requireThat(Object.hasOwn(codes,result.status) && codes[result.status] === child.status,
    "Incomplete result from gamma "+args[0]);
  return result;
}

function coverage(u) {
  const key = (op,reply,name)=>[op,reply ?? "",name].join("/");
  const expected = (u.p.layout.rules ?? []).map(r=>key(r.operation,r.reply,r.name));
  const entries = u.input.graph.plan.exchanges.entries;
  const actual = entries.flatMap(e=>e.names.map(n=>key(e.operation,e.reply,n)));
  requireThat(same(actual.sort(),expected.sort()),"Incomplete executable rule inventory in "+u.report.file);
}

function compare(compiler,previous,current,dir) {
  const out = dir && join(dir,"refine");
  const args = ["refine",previous.file,current.file,"--decisions-only","--json"];
  if (out) args.push("--out",out);
  const r = run(compiler,args,{proved:0,changed:1,unverified:2});
  requireThat(r.schema === 1 && r.enforcement === "excluded","Unexpected decision comparison");
  for (const [file,u] of [[r.before,previous],[r.after,current]]) if (file) {
    requireThat(file.digest === u.p.info.digest && file.version === u.p.machine.version,
      "Build changed during decision comparison");
    file.file = basename(file.file);
  }
  // Retain the separate checker's full result and queries, without
  // requiring the same checkout directory during a subsequent replay.
  if (out) writeFileSync(join(out,"report.json"),JSON.stringify(r,null,2)+"\n");
  return r;
}

export async function previousProgram(compiler,file,root) {
  const u = structural(compiler,file);
  if (root) {
    u.releaseDir = join(root,"upgrade");
    mkdirSync(u.releaseDir,{mode:0o700});
    u.out = u.releaseDir;
    // The earlier search and cross-release guard proofs have separate
    // induction obligations. Keep each program's artifacts together.
    if (u.report.role === "standalone") {
      u.out = join(u.releaseDir,"previous");
      mkdirSync(u.out,{mode:0o700});
    }
  }
  archiveProgram(u);
  if (u.report.role === "standalone") {
    prepare(u);
    certify(u,u.out);
  } else validateSource(u,u.out);
  await bind(compiler,u);
  return u;
}

export async function upgrade(compiler,old,current,peer,schedule) {
  const out = old.releaseDir;
  const {previous,candidate,...schema} = run(compiler,["compat",old.file,current.file,"--json"],
    {compatible:0,incompatible:1,unverified:2,invalid:1});
  const versions = [old,current].map(u=>u.p.machine.version);
  requireThat(previous === old.file && candidate === current.file && same(schema.versions,versions),
    "Different versions in schema comparison");
  const result = {
    previous:old.report,versions,schema,checks:[],
    scope:"Previous program from fresh launch. One changing endpoint and a fixed peer. No deployment or external outcome guarantee."
  };
  function check(name,holds,reason) {
    result.checks.push({id:"upgrade/"+name,status:holds ? "proved" : "open",...(!holds && {reason})});
  }
  check("schema",schema.status === "compatible",schema.diagnostics[0]?.message ?? schema.status);
  if (schema.status !== "compatible") return result;
  requireThat(old.report.role === current.report.role && [old,current,peer].filter(Boolean).every(u=>complete(u.report)),
    "Incomplete source correspondence for release comparison");
  for (const u of [old,current,peer].filter(Boolean)) coverage(u);
  const plain = result.comparison = compare(compiler,old,current,out);
  const bound = !!plain.before && !!plain.after;
  check("decisions",bound && plain.status === "proved" && plain.proven.includes("freshDecisionEquivalence"),
    plain.error ?? "Fresh decisions differ");
  const m = plain.migration;
  const paired = bound && same([m?.from,m?.to],versions);
  const failed = paired && m.obligations?.find(q=>q.status === "model" && q.example?.replayed);
  if (failed) {
    const {change,error} = failed.example;
    result.checks.push({id:"upgrade/frames",status:"refuted",obligation:failed.digest,
      reason:failed.label+" · "+(change ? "changed "+change.path : error.name)+
        " on a typed earlier snapshot. Reachability checked separately."});
  } else check("frames",paired && m.status === "proved" && m.tags.length,
    m?.reason ?? "No proof for the earlier schema");

  const frames = paired && commitFrames(compiler,old,current,plain,out);
  if (frames) result.commits = frames.report;
  const inspect = runs=>{
    if (frames) recordFrames(frames.report,old.p,current.p,runs);
  };

  const a = result.admission = acceptance(old.input.graph,current.input.graph,peer?.input.graph,out);
  const first = a.checks.find(q=>q.status !== "proved");
  const general = a.checks.find(q=>q.wire !== "proved");
  check("acceptance",a.checks.length && !first,first ? first.id+" · "+first.reason : "No guarded retained routes");
  check("wire",a.checks.length && !general,general ? general.id+" · typed inclusion "+general.wire : "No guarded retained routes");
  if (current.report.role === "standalone") {
    result.scope = "One standalone machine from earlier committed replays. No deployment or external outcome guarantee.";
    result.restarts = await liveStandalone(old,current,out,schedule,inspect,frames?.targets);
    result.checks.push(...standaloneChecks(result.restarts));
  } else {
    const task = current.report.role === "task" ? current : peer;
    const supported = peer && task.p.key && (old.report.role !== "task" || old.p.key);
    result.restarts = supported ? await livePair(compiler,old,current,peer,out,inspect) :
      {samples:[],reason:"Needs a keyed task and a linked worker"};
    result.checks.push(...sampleChecks(result.restarts));
  }
  if (frames) result.checks.push(commitCheck(frames.report));
  return result;
}

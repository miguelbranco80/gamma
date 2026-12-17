// node history.mjs plan NEW_DIR
// node history.mjs single|pair|recover|score DIR [suite[/id-prefix] ...]
// Run the three modes separately. Scoring requires all selected reports.
// The old statuses come from each suite's pinned JSON. Labels describe the
// original oracles. These runs never execute the owner tests or grade intent.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { subjects, corpusHash, digest } from "./subjects.mjs";
import { variants as measure } from "./measure/variants.mjs";
import { cases as radio } from "./radio/prepare.mjs";
import { candidates as supply, checkFreeze } from "./supply/produce.mjs";
import { edits } from "./pocket/edits.mjs";
import { fingerprints, overlap } from "./overlap.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { readings } from "./readings.mjs";

const [mode, dir, ...filters] = process.argv.slice(2);
const modes = ["single", "pair", "recover"];
const reading=mode==="plain" || mode==="read";
assert(dir && (reading || [...modes, "plan", "score"].includes(mode)), "history.mjs plan|single|pair|recover|score|plain|read DIR [suite/id ...]");
const home = import.meta.dirname, out = resolve(dir);
const gamma = resolve(process.env.GAMMA ?? join(home, "../../compiler/bin/gamma"));
const read = path => readFileSync(resolve(home, path), "utf8");
const json = path => JSON.parse(read(path));
const save = (file, body) => writeFileSync(file, body, { flag: "wx" });
const categories = {
  good: ["control", "base", "baseline", "equivalent", "refactor"],
  policy: ["policy", "change", "intentional"],
  fault: ["stuck", "meaning", "protocol", "fault", "error", "mistake"],
  environment: ["environment"], static: ["static"],
};
const bundled = ["root","fresh","measure"];
const extra = ["radio","supply","dispatch","pocket"];
const generated = new Map();
function add(app, label, kind, source, previous, id = digest(source)) {
  const group = Object.keys(categories).find(g => categories[g].includes(kind));
  const key = app + "/" + id;
  assert(group && !generated.has(key), key);
  generated.set(key, { app,id,label,kind,group,sourceSHA256:digest(source),previousSHA256:digest(previous),source,previous });
}

assert.equal(corpusHash, json("freeze.json").corpusSHA256);
for (const s of subjects) add("root", s.id, s.group, s.source, s.previous, digest(corpusHash+"|"+s.id).slice(0,6));
for (const app of ["warehouse","conference"]) {
  const { variants } = await import("./fresh/"+app+"/variants.mjs");
  assert.equal(digest(JSON.stringify(variants)), json("fresh/freeze.json").hashes[app].cases);
  for (const v of variants) add("fresh", app+"/"+v.id, v.group, v.source, variants[0].source, digest(v.source).slice(0,8));
}
assert.equal(digest(JSON.stringify(measure)), json("measure/after.json").digest);
for (const v of measure) add("measure", v.id, v.group, v.source, measure[0].source, digest(v.source).slice(0,8));

// Reuse generators that publish files, keeping their answers out of the review directory.
const tmp = mkdtempSync(join(tmpdir(), "gamma-history-"));
try {
  for (const app of ["pickup","subtitle"]) {
    const target = join(tmp,app);
    execFileSync(process.execPath,[join(home,"field",app,"prepare.mjs"),target]);
    for (const c of json(join(target,"cases.json"))) add("field",app+"/"+c.id,c.kind,
      read(join(target,c.id+".gamma")),read(join(target,"base.gamma")));
  }
  const target = join(tmp,"dispatch");
  execFileSync(process.execPath,[join(home,"dispatch/releases.mjs"),target]);
  const base = read(join(target,"blind/original.gamma"));
  add("dispatch","original","base",base,base);
  for (const c of json(join(target,"answers.json")).candidates)
    add("dispatch",c.reason,c.intent,read(join(target,"blind",c.sha256+".gamma")),base);
} finally { rmSync(tmp,{recursive:true,force:true}); }
for (const c of radio) add("radio",c.delta,c.kind,c.source,radio[0].source,c.id.slice(0,8));
checkFreeze();
for (const c of supply) add("supply",c.title,c.kind,c.source,supply[0].source,c.id);
const original = read("pocket/pocket-copy.gamma");
add("pocket","original","base",original,original);
for (const c of edits(original)) add("pocket",c.reason,c.intent,c.source,original);

// History determines the order. Check the declared modes independently.
const rows = [];
for (const app of [...bundled,"field",...extra]) {
  const file = { root:"second", measure:"measure/after", supply:"supply/first" }[app] ?? app+"/second";
  const raw = json(file+".json");
  for (const r of raw.rows ?? raw) {
    const id = r.code ?? r.hash?.slice(0,8) ?? (app==="field" ? r.digest : app==="measure" ?
      digest(measure.find(v=>v.id===r.id).source).slice(0,8) : r.id);
    const row = generated.get(app+"/"+id);
    assert(row && !row.old, app+"/"+id);
    if (r.digest || r.hash) assert.equal(row.sourceSHA256, r.digest ?? r.hash);
    if (r.kind || r.group) assert.equal(row.kind, r.kind ?? r.group);
    row.old = {};
    for (const m of modes) {
      const eligible = m==="single" || (m==="recover" ? extra.includes(app) :
        bundled.includes(app) || row.source!==row.previous);
      assert.equal(Boolean(r[m]), eligible, app+"/"+id+"/"+m);
      if (eligible) row.old[m] = Array.isArray(r[m]) ? r[m][0] : r[m];
    }
    row.singleRecovery = bundled.includes(app);
    const {source,previous,...identity} = row;
    rows.push(identity);
  }
}
const counts = (list, key) => Object.fromEntries(Object.entries(Object.groupBy(list,key)).map(([k,v])=>[k,v.length]));
assert.equal(new Set(rows.map(r=>r.sourceSHA256)).size,191);
assert.equal(generated.size,rows.length);
assert.deepEqual(modes.map(m=>rows.filter(r=>r.old[m]).length),[191,185,84]);
assert.deepEqual(counts(rows,r=>r.group),{ good:58, fault:104, policy:26, static:2, environment:1 });
// Full source and predecessor hashes, labels, historical verdicts and modes.
// Independently matched against the saved case keys and all 460 earlier runs.
const fingerprint = digest(JSON.stringify(rows));
assert.equal(fingerprint,"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const manifest = join(out,"manifest.json");
if (mode==="plan") {
  assert.equal(filters.length,0);
  mkdirSync(out);
  save(manifest,JSON.stringify(rows,null,2)+"\n");
  console.log(rows.length,"programs",fingerprint);
  process.exit(0);
}
assert.deepEqual(json(manifest),rows);
const selected = rows.filter(r=>!filters.length || filters.some(f=>(r.app+"/"+r.id).startsWith(f)));
for (const f of filters) assert(selected.some(r=>(r.app+"/"+r.id).startsWith(f)),f);
assert(reading || mode==="score" || selected.some(r=>r.old[mode]),"No eligible reports selected");
const exits = { analyzed:0, preserved:0, invalid:1, changed:1, incompatible:1, review:1, failed:1, unverified:2 };
if (reading) readings(mode,{selected,generated,out,gamma,exits,fingerprint,total:rows.length});
else for (const row of selected) for (const m of modes) {
  if (!row.old[m] || mode!=="score" && mode!==m) continue;
  const {app,id} = row, cwd = join(out,m,app,id), pair = m==="pair";
  const {previous,source} = generated.get(app+"/"+id);
  const files = !pair ? ["app.gamma"] : app==="radio" ? ["before.gamma","after.gamma"] :
    [app==="field"?"old.gamma":"previous.gamma","app.gamma"];
  const recover = m==="recover" || m==="single" && row.singleRecovery;
  const target = bundled.includes(app) ? "audit" : "proof";
  const args = ["review",...files,...(recover?["--recover"]:[]),"--out",target];
  const reportFile = join(cwd,target,"report.json"), meta = join(cwd,"run.json");
  if (mode!=="score") {
    mkdirSync(join(out,m,app),{recursive:true});
    mkdirSync(cwd);
    if (pair) save(join(cwd,files[0]),previous);
    save(join(cwd,files.at(-1)),source);
    const run = spawnSync(gamma,args,{ cwd,encoding:"utf8",timeout:300000,maxBuffer:16<<20 });
    save(join(cwd,"review.txt"),run.stdout ?? "");
    save(join(cwd,"stderr.txt"),run.stderr ?? "");
    assert.ifError(run.error);
    assert.equal(run.signal,null,run.stderr);
    save(meta,JSON.stringify({args,exit:run.status,sha256:digest(read(reportFile))})+"\n");
  }
  if (pair) assert.equal(read(join(cwd,files[0])),previous);
  assert.equal(read(join(cwd,files.at(-1))),source);
  const report = json(reportFile);
  const {status,files:names,evidence:e} = report;
  assert.equal(report.schema,1);
  assert.deepEqual(names,files);
  assert(Object.hasOwn(exits,status));
  assert.deepEqual(json(meta),{args,exit:exits[status],sha256:digest(read(reportFile))});
  if (status==="preserved") assert(pair && e.proof?.status==="proved" && e.proof.enforcement==="included" &&
    e.proof.proven.includes("freshDecisionEquivalence"));
  if (status==="analyzed") assert(!pair && e.currentExecutions?.status==="sampled" && (!recover || e.recovery?.status==="sampled"));
  if (status==="incompatible") assert(pair && e.compatibility?.status==="incompatible");
  if (status==="changed") {
    const evidence = ["proof","search","sourceReplay","upgrade","guardHistories","validatorHistories","migrationHistory"]
      .filter(k=>e[k]?.change);
    if (e.boundReplay?.trials.some(t=>t.change)) evidence.push("boundReplay");
    if (e.cutoffPair?.status==="changed" && e.cutoffPair.trials.some(({before,after})=>
      before.requests.length!==after.requests.length || before.calls.length!==after.calls.length)) evidence.push("cutoffPair");
    assert(pair && evidence.length, "Missing difference in " + reportFile);
    row.differences=evidence;
  }
  if (recover) row[m==="single"?"singleRecoveryStatus":"separateRecoveryStatus"]=e.recovery?.status ?? "absent";
  if (status==="invalid") {
    const rejected = e.current ?? e.compatibility;
    assert(rejected?.status==="invalid" && rejected.diagnostics.some(d=>d.code));
    row[m+"Diagnostics"]=rejected.diagnostics.map(d=>d.code);
  }
  if (status==="failed") {
    // Stop for review on new kinds of failure. A tool error is never
    // evidence that the application can stop here or throw this error.
    const {deadlock:d,currentExpressions:x} = e;
    const stopped = d?.status==="replayed" && d.final?.terminal===false && d.trace?.length;
    const failed = x?.status==="failed" && x.firstFailure?.replayed && x.firstFailure.trace?.length;
    assert(stopped || failed, "Need confirmed failure in "+reportFile);
    row[m+"Failure"]=stopped ? "deadlock" : x.firstFailure.name;
  }
  if (!recover) assert(!e.recovery);
  row[m]=status;
  row[m+"File"]=reportFile;
  if (mode!=="score") console.log(m,app,id,status);
  else if (m==="single") {
    row.brief=brief(report);
    row.facts=fingerprints(report);
  }
}
if (mode==="score") {
  const totals = {};
  for (const [group,list] of Object.entries({ ...Object.groupBy(selected,r=>r.group), total:selected })) {
    totals[group]=Object.fromEntries(modes.map(m=>[m,counts(list.filter(r=>r.old[m]),r=>r[m])]));
  }
  const scope = {
    singlePlain: selected.filter(r=>!r.singleRecovery).length,
    singleFailures: counts(selected.filter(r=>r.single==="failed"),r=>r.singleFailure),
    singleRecovery: counts(selected.filter(r=>r.singleRecovery),r=>r.singleRecoveryStatus),
    separateRecovery: counts(selected.filter(r=>r.recover),r=>r.separateRecoveryStatus),
    selfPairs: counts(selected.filter(r=>r.pair && r.sourceSHA256===r.previousSHA256),r=>r.pair),
    differentSources: counts(selected.filter(r=>r.pair && r.sourceSHA256!==r.previousSHA256),r=>r.pair),
  };
  const overlaps=overlap(selected);
  for (const row of selected) delete row.facts;
  console.log(JSON.stringify({fingerprint,complete:selected.length===rows.length,scope,totals,overlaps,rows:selected},null,2));
}

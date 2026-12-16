// Follow an actual new write on the same route after a first lost
// reply. Kill a second process there. No script or adapter from the app.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { requireThat, same } from "../../compiler/bin/model/load.mjs";
import { proveLoss } from "../../compiler/bin/model/loss-proof.mjs";
import { observeLoss } from "../../compiler/bin/model/loss-samples.mjs";
import { checkBodies } from "../../compiler/bin/model/recovery-bodies.mjs";
import { bounds, crash, copyImage, discover, recover } from "../../compiler/bin/model/recovery-search.mjs";
import { inputs, load } from "../../compiler/bin/model/recovery.mjs";
import { corpus } from "./bare.mjs";
import { gamma } from "./recovery-fixture.mjs";

const snapshot = value => JSON.parse(JSON.stringify(value));
const lossAt = (trace,w) => trace.findIndex(s=>(s.instanceId ?? "sample") === w.instanceId &&
  s.event === w.kind+"::UncertainCrash" &&
  s.phase === "Step" && s.deferred === false &&
  s.replyTo?.attemptId === w.attemptId && s.replyTo?.claimGen === w.claimGen);

function probe(first) {
  let candidate;
  function observe(cut,info,path,index,run) {
    const w = first.claim, s = info.claim;
    if (candidate || cut !== "after-write" || s.kind !== w.kind ||
        s.instanceId !== w.instanceId || s.attemptId <= w.attemptId || s.claimGen !== 1) return;
    const at = lossAt(run.trace,w);
    if (at < 0 || !run.trace.slice(at).some(t=>(t.instanceId ?? "sample") === w.instanceId && t.issued?.some(cmd=>
        cmd.kind === s.kind && cmd.attemptId === s.attemptId))) return;
    const image = run.snapshot();
    if (image.saved.work.length !== 1) return;
    // A normal trial would append a reply to the same object. Preserve
    // the exact values while still inside the simulated service.
    candidate = snapshot({ target:{cut,kind:s.kind,state:info.state,instanceId:info.instanceId,path,index},
      expected:{cut,...info,...image} });
  }
  return {observe,get candidate() {return candidate;}};
}

function check({compiled,proof,program,local},c) {
  const recovery = {compiled,program,local,cases:[c],bodies:checkBodies([c])};
  requireThat(recovery.bodies.status === "sampled", "A generated command, SQLite row, dispatch or service record changed");
  if (!proof) return {bodies:recovery.bodies};
  const result = structuredClone(proof);
  observeLoss(result,recovery);
  requireThat(result.status === "analyzed","Lost reply equality disagrees with a dispatch");
  return {bodies:recovery.bodies,observations:result.samples.observations,unmatchedLoss:result.samples.unmatchedLoss,
    rows:result.rows.filter(r=>r.sample)};
}

function view(c,prefix,continuation) {
  return {cut:c.cut,kind:c.kind,instanceId:c.instanceId,machine:c.machine,
    interrupted:c.claim,saved:c.saved,prefix,recovery:continuation};
}

// The middle trace is the one saved by the second dying process. The
// third owner recovered the unchanged fingerprint of that checkpoint.
// Inspect the very same tails twice. Keep the possible originals distinct.
export function compare(report,first,second,continuation) {
  const reached = lossAt(second.trace,first.claim);
  requireThat(reached >= 0 && first.machine === second.machine && second.claim.instanceId === first.claim.instanceId &&
    second.claim.kind === first.claim.kind &&
    second.claim.attemptId > first.claim.attemptId && first.saved.work.length === 1 &&
    second.saved.work.length === 1,"Different or ambiguous second interruption");
  const matched = continuation.outcomes.filter(o=>lossAt(o.trace,second.claim) >= 0).length;
  const original = view(first,first.trace,{outcomes:continuation.outcomes.map(o=>({
    ...o,trace:[...second.trace,...o.trace],
  }))});
  const latest = view(second,[...first.trace,...second.trace],continuation);
  return {matched,original:check(report,original),latest:check(report,latest)};
}

export async function repeated(file) {
  const p = await load(gamma,file);
  const role = p.writer?.file === file ? "writer" : "task";
  const program = p.local?.[role].program ?? p.machine.name;
  const report = {program,compiled:p.digest,local:p.local,kills:0,trials:[],skipped:[],bounds,
    scope:"First new write on the same route with one outstanding dispatch at each kill. " +
      "One owner at a time, at most one local caller, simulated services. The second write can be intentional."};
  const discovery = await load(gamma,file,true,p.peerFile);
  requireThat(discovery.digest === p.digest, "Program changed during discovery");
  const gaps = new Set(p.gaps);
  const {cases} = await discover(discovery,inputs(p,bounds.arguments),gaps);
  const cuts = cases.filter(c=>c.cut==="after-write" && (!p.local || c.machine===program));
  if (!cuts.length) report.skipped.push("No sampled write interruption");
  const digest = p.local?.[role].compiled ?? p.digest;
  report.proof = proveLoss(inductionPlan(gamma,file,digest,{exchange:true}));
  for (const target of cuts) {
    const root = mkdtempSync(join(tmpdir(),"gamma-twice-"));
    try {
      const first = crash(gamma,file,p,root,target);
      report.kills++;
      if (first.saved.work.length !== 1) {report.skipped.push(first.kind+" concurrent");continue;}
      const seek = probe(first);
      const ordinary = await recover(p,root,first,gaps,seek.observe);
      const baseline = check(report,view(first,first.trace,ordinary));
      if (!seek.candidate) {report.skipped.push(first.kind+" no sampled second lone write");continue;}
      const dir = join(root,"second");
      copyImage(root,dir);
      const second = crash(gamma,file,p,dir,seek.candidate.target,first);
      report.kills++;
      requireThat(same(second,seek.candidate.expected),"Second kill diverged from the selected dispatch");
      const next = {...second,trace:[...first.trace,...second.trace],repeated:true};
      const continuation = await recover(p,dir,next,gaps);
      const compared = compare(report,first,second,continuation);
      report.trials.push({args:target.args,first,second,ordinary,baseline,continuation,...compared});
    } finally {rmSync(root,{recursive:true,force:true});}
  }
  report.gaps = [...gaps];
  return report;
}

async function measure(dir) {
  mkdirSync(dir);
  const results = [];
  for (const {file,sha256,executable} of corpus(join(dir,"programs"))) if (executable) {
    const r = await repeated(join(dir,"programs",file));
    const out = results.length+".json";
    writeFileSync(join(dir,out),JSON.stringify(r,null,2)+"\n");
    const count = {programs:1,sampled:Number(r.trials.length>0),kills:r.kills,
      trials:r.trials.length,continuations:0,bodyChecks:0,requestPairs:0};
    for (const t of r.trials) {
      count.continuations += t.matched;
      for (const side of [t.original,t.latest]) {
        count.bodyChecks += side.bodies.comparisons;
        count.requestPairs += side.observations ?? 0;
      }
    }
    results.push({file,sha256,out,count});
    console.log(file,count.kills,"kills,",count.continuations,"samples with two losses");
  }
  const totals = {};
  for (const {count} of results) for (const [k,n] of Object.entries(count)) totals[k] = (totals[k]??0)+n;
  writeFileSync(join(dir,"results.json"),JSON.stringify({totals,results},null,2)+"\n");
  console.log(totals);
}

async function main([file,option]) {
  requireThat(file && (file!=="--corpus" || option),"Supply a Gamma program or --corpus NEW_DIRECTORY");
  if (file==="--corpus") return measure(resolve(option));
  const r = await repeated(resolve(file));
  if (option==="--json") console.log(JSON.stringify(r,null,2));
  else {
    console.log(r.program,r.kills,"process kills.",r.scope);
    for (const t of r.trials) {
      console.log(" ",t.first.kind,"#"+t.first.claim.attemptId,"→ #"+t.second.claim.attemptId,
        "·",t.matched,"continuations ran both loss handlers.");
      for (const anchor of ["original","latest"]) {
        const summary = t[anchor];
        console.log("   ",anchor,summary.bodies.comparisons,"body comparisons,",
          summary.observations ?? "no","request pairs.");
        for (const row of summary.rows ?? []) for (const u of row.sample.unmatched)
          console.log("     ",row.operation,u.field,JSON.stringify(u.value),"differs from",JSON.stringify(u.prior));
      }
    }
    for (const gap of [...r.skipped,...r.gaps]) console.log("  Gap ·",gap);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main(process.argv.slice(2));

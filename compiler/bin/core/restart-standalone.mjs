// A fresh boot can legally replace a dispatched read or produce an
// uncertain answer to a write. In that case replaying the previous
// adapter's answer as a new event would exercise the wrong protocol.
import { copyFileSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArithmeticError,ClockRegressionError,ContractError,ProtocolError,RefinementError,SqliteGammaStore } from "../../../runtime/src/index.ts";
import { hash,requireThat,same } from "../model/load.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { checkpoints } from "./checkpoints.mjs";
import { demonstrate } from "./evidence.mjs";
import { archiveRestarts,compareRestarts,sampledCheck,unchanged } from "./restart.mjs";
import { observable,saved } from "./saved.mjs";

function plans(cuts) {
  const work = [];
  for (const [i,seed] of cuts.entries()) {
    const {image,action:{phase,after,now}} = seed;
    const pending = image.commands.filter(c=>c.status === "Pending");
    const active = image.commands.filter(c=>c.status === "Dispatched");
    const timers = image.timers.filter(t=>t.status === "Active");
    const summary = {cut:i+1,state:image.owners[0].state.tag,after,phase,
      pending:pending.length,dispatched:active.length,timers:timers.length};
    function add(mode,atMs,rest=[]) {
      work.push({image,seed,rest,length:mode === "continue" ? rest.length+1 : 2,summary:{...summary,mode,atMs,suffix:rest.length}});
    }
    if (!active.length) add("continue",now,cuts.slice(i+1).filter(c=>c.action.phase === "committed"));
    if (active.length || pending.length || timers.length) add("pump",now);
    // Also leave the worker asleep until the first timer or dispatch
    // deadline. Recovery order remains entirely up to the runner.
    const deadlines = [...timers.map(t=>t.due_at_ms),...pending.map(c=>c.safe_until_ms)];
    const next = Math.min(...deadlines.filter(t=>Number.isSafeInteger(t) && t>now));
    if (Number.isSafeInteger(next)) add("delayed",next);
  }
  return work;
}

function open(file,p,now) {
  const store = new SqliteGammaStore({dbPath:file,bootId:"startup",nowMs:()=>now});
  try { store.upgrade(p.machine); }
  finally { store.close(); }
  return saved(file);
}

// Newly acquired leases have a new owner. Every old generation, the
// original deadlines and the earlier owners of retired rows must agree.
function controlStep(seed,expected,claims,image,effects) {
  const original = structuredClone(expected.image);
  const {steps,emits,calls} = expected.action;
  const boot = n=>n-seed.action.boot+1;
  for (const claim of claims) {
    const c = original.commands.find(c=>c.instance_id === claim.instanceId && c.attempt_id === claim.attemptId);
    requireThat(c && c.claim_gen === claim.claimGen && /^replay-\d+$/.test(c.boot_id),"Missing original claim");
    c.boot_id = "resume-"+boot(Number(c.boot_id.slice(7)));
  }
  unchanged(original,image,"earlier continuation");
  unchanged({steps,emits,claims:expected.action.claims,calls:calls.map(c=>({...c,boot:boot(c.boot)}))},
    effects,"earlier effects");
}

async function execute(dir,plan,index,previous,p,control) {
  const {seed,summary,rest} = plan;
  const file = join(dir,(control ? "candidate-" : "control-")+index+".db");
  const path = [], claims = [];
  let stage = "open", now = seed.action.now, at = summary.after;
  const failures = [];
  const witness = {dbPath:file,resume:true,states:[],reboots:[],
    onDispatchError:e=>failures.push(e)};
  try {
    copyFileSync(seed.file,file);
    const first = open(file,p,now);
    if (!control) unchanged(seed.image,first,"original database");
    await scriptedRun(p,async driver=>{
      function observe(image,effects) {
        const view = {...observable(image,[p],previous),wake:driver.wake(),effects};
        const other = control?.path[path.length];
        path.push({image,view});
        if (control) unchanged(other?.view,view,"after input "+at);
      }
      observe(first);
      stage = summary.mode;
      const replay = stage === "continue";
      for (const target of replay ? rest : [null]) {
        const c = driver.claims.length, a = driver.calls.length, e = driver.emits.length;
        let steps;
        if (replay) {
          at = target.action.after;
          now = target.action.now;
          const reply = await driver.step(structuredClone(target.action.input));
          steps = reply.steps;
        } else {
          now = summary.atMs;
          steps = await driver.pumpAt(now);
        }
        if (failures.length) throw failures[0];
        const image = saved(file);
        const effects = {steps,emits:driver.emits.slice(e),claims:driver.claims.slice(c),calls:driver.calls.slice(a)};
        claims.push(...effects.claims);
        if (!control && replay) controlStep(seed,target,claims,image,effects);
        observe(image,effects);
      }
    },{startMs:now,witness});
    stage = "reopen";
    unchanged(path.at(-1).image,open(file,p,now),"database on second open");
    return {path,reopened:true};
  } catch (error) {
    // A broken comparison environment can never establish a change.
    const known = [ArithmeticError,ClockRegressionError,ContractError,ProtocolError,RefinementError]
      .some(type=>error instanceof type) || error.name === "Error" &&
      /^(Changed |Migration would strand |Saved terminal flag |No migrate\(\) defined)/.test(error.message);
    return {path,inconclusive:!known,error:{stage,at,reason:error.message.slice(0,256)}};
  }
}

// Freeze the full plan before executing any branch. Repeating an idle
// restart must never stand in for the missing deadline at the same cut.
function manifest(rows) {
  return hash(JSON.stringify(rows.map(r=>[r.cut,r.state,r.phase,r.after,r.pending,r.dispatched,
    r.timers,r.mode,r.atMs,r.suffix])));
}

export async function standaloneRestarts(dir,cuts,previous,candidate) {
  requireThat(cuts.length,"Empty standalone history");
  const work = plans(cuts);
  const inventory = manifest(work.map(w=>w.summary));
  const checked = await compareRestarts(work,(plan,index,control)=>
    execute(dir,plan,index,previous,control ? candidate : previous,control));
  return {inventory,history:cuts.map(({action,image})=>({action,image})),...checked};
}

// The candidate cannot choose the examples. Freeze every successfully
// committed ordinary replay from the old build before copying any store.
export async function liveStandalone(old,current,out) {
  old.histories = [];
  await demonstrate(old,old.out);
  const ids = (old.report.traces ?? []).filter(t=>t.kind === "runner" &&
    t.reopened && t.result === "committed").map(t=>t.index);
  const inputs = old.histories.filter(h=>h.run.reopened && h.run.result === "committed");
  requireThat(same(ids,inputs.map(h=>h.trace)),"Different standalone release inventory");
  const runs = [];
  for (const {trace,run} of inputs) {
    const dir = mkdtempSync(join(tmpdir(),"gamma-release-"));
    try {
      const cuts = await checkpoints(dir,old.p,run);
      const checked = await standaloneRestarts(dir,cuts,old.p,current.p);
      runs.push({trace,points:cuts.length,...checked});
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  const evidence = archiveRestarts(runs,
    "All committed standalone search runs from the earlier program. Identical suffixes without dispatched calls. "+
    "One fresh pump at restart and at the next recorded deadline where available. Synthetic adapters.",
    out,({before,control,candidate,...row})=>row);
  return {...evidence,ids};
}

export function standaloneChecks({samples,ids}) {
  const rows = samples.flatMap(s=>s.cuts.map(c=>({...c,trace:s.trace})));
  const missing = !same(ids,samples.map(s=>s.trace)) || samples.some(s=>!s.points ||
    manifest(s.cuts) !== s.inventory || new Set(s.cuts.map(c=>c.cut)).size !== s.points ||
    s.cuts.some(c=>!(c.cut>=1 && c.cut<=s.points))) ? "Incomplete earlier history" : undefined;
  const describe = c=>"run "+c.trace+", "+c.state+" after input "+c.after+" ("+c.phase+", "+c.mode+")";
  const suffix = rows.filter(c=>c.mode === "continue");
  return [
    sampledCheck("continuation",suffix,missing ?? (suffix.some(c=>c.suffix) ? undefined : "No nonempty earlier suffix"),describe),
    sampledCheck("recovery",rows.filter(c=>c.mode === "pump" || c.mode === "delayed"),missing,describe)
  ];
}

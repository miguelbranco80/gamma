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
import { seekFrames } from "./frame-search.mjs";
import { archiveRestarts,compareRestarts,sampledCheck,unchanged } from "./restart.mjs";
import { observable,saved } from "./saved.mjs";
import { temporal } from "./temporal.mjs";

// Even if later arrivals can overtake earlier ones, each replay
// consumes one event. Count only the releases that require saved work.
function releases(rest) {
  let released = 0, later = 0;
  for (const {action} of rest) for (const step of action.steps) {
    if (step.deferred) later++;
    if (step.phase === "Replay") {
      if (later) later--;
      else released++;
    }
  }
  return released;
}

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
      const queued = image.inbox.length, released = releases(rest);
      requireThat(released<=queued,"More earlier deliveries than saved messages");
      work.push({image,seed,rest,length:mode === "continue" ? rest.length+1 : 2,
        summary:{...summary,mode,atMs,suffix:rest.length,...(queued && {queued,released})}});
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

// Explain a changed wake on the candidate. This diagnostic runs after
// the first difference, with no new inputs or adapter answers. It can
// never establish agreement or replace the control's measured suffix.
async function nextRound(file,p,now,{image,view}) {
  const {wake} = view;
  if (wake.kind === "Blocked" || image.commands.some(c=>c.status === "Dispatched")) return;
  const atMs = wake.kind === "DueAt" ? wake.dueAtMs : now;
  try {
    unchanged(image,open(file,p,now),"before next wake");
    const data = await scriptedRun(p,async driver=>{
      unchanged(wake,driver.wake(),"next wake");
      const steps = await driver.pumpAt(atMs);
      return {image:saved(file),steps,calls:driver.calls,emits:driver.emits,wake:driver.wake()};
    },{startMs:now,witness:{dbPath:file,resume:true,states:[],reboots:[]}});
    unchanged(data.image,open(file,p,atMs),"after next wake");
    const issues = data.image.commands.slice(image.commands.length).map(({kind,attempt_id})=>({
      operation:kind,attempt:attempt_id,number:data.image.commands.filter(c=>c.kind === kind && c.attempt_id<=attempt_id).length
    }));
    return {status:"observed",atMs,events:data.steps.map(s=>s.event),issues,data};
  } catch (e) {
    return {status:"open",atMs,reason:e.message.slice(0,160)};
  }
}

async function execute(dir,plan,index,previous,p,control) {
  const {seed,summary,rest} = plan;
  const file = join(dir,(control ? "candidate-" : "control-")+index+".db");
  const path = [], claims = [];
  let stage = "open", now = seed.action.now, at = summary.after, wakeChanged;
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
        wakeChanged = other && !same(other.view.wake,view.wake);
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
    const followUp = wakeChanged && known ? await nextRound(file,p,now,path.at(-1)) : undefined;
    let reason = error.message.slice(0,256);
    if (followUp?.issues?.length) {
      const {operation,number} = followUp.issues[0];
      reason += " · next wake issues "+operation+" command "+number;
    }
    return {path,followUp,inconclusive:!known,error:{stage,at,reason}};
  }
}

// Freeze the full plan before executing any branch. Repeating an idle
// restart must never stand in for the missing deadline at the same cut.
function manifest(rows) {
  return hash(JSON.stringify(rows.map(r=>[r.cut,r.state,r.phase,r.after,r.pending,r.dispatched,
    r.timers,r.mode,r.atMs,r.suffix,r.queued,r.released])));
}

export async function standaloneRestarts(dir,cuts,previous,candidate) {
  requireThat(cuts.length,"Empty standalone history");
  const work = plans(cuts);
  const inventory = manifest(work.map(w=>w.summary));
  const checked = await compareRestarts(work,(plan,index,control)=>
    execute(dir,plan,index,previous,control ? candidate : previous,control));
  return {inventory,history:cuts.map(({action,image})=>({action,image})),...checked};
}

// Use the same finite schedule settings on the old build. Its own
// refinement, command ceilings and FIFO histories choose the inputs.
// Only the final model supplies queued runs. Earlier refinement rounds
// may have exercised the exact same sequence.
async function explore(old,schedule) {
  old.histories = [];
  await demonstrate(old,old.out);
  if (!schedule) return [];
  const {deferred} = old.input.graph.plan.replySchema;
  const fifo = deferred.length ? schedule.fifo : 0;
  old.deferredHistories = [];
  const model = old.report.temporal = await temporal(old,old.out,{ordered:schedule.ordered,fifo});
  const prefix = "model/"+(model.directory === "." ? "" : model.directory+"/");
  const ids = model.transactions.filter(r=>r.status === "replayed").map(r=>prefix+"group-"+r.index);
  const queued = old.deferredHistories.filter(h=>ids.includes(h.trace));
  requireThat(same(ids,queued.map(h=>h.trace)),"Missing earlier queued execution");
  return queued;
}

// Freeze the ordinary runs, then allow additional migration questions
// to suggest inputs. Every new run must survive the same control.
export async function liveStandalone(old,current,out,schedule,inspect,targets=[]) {
  const queued = await explore(old,schedule);
  await seekFrames(old,current,targets,queued);
  old.histories.push(...queued);
  const ids = (old.report.traces ?? []).filter(t=>t.kind === "runner" &&
    t.reopened && t.result === "committed").map(t=>t.index).concat(queued.map(h=>h.trace));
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
  inspect(runs);
  const evidence = archiveRestarts(runs,
    "All committed standalone search runs from the earlier program. Identical suffixes without dispatched calls. "+
    "One fresh pump at restart and at the next recorded deadline where available. Synthetic adapters.",
    out,({before,control,candidate,...row})=>row);
  return {...evidence,ids,...(schedule?.fifo && {fifo:schedule.fifo})};
}

export function standaloneChecks({samples,ids,fifo}) {
  const rows = samples.flatMap(s=>s.cuts.map(c=>({...c,trace:s.trace})));
  const missing = !same(ids,samples.map(s=>s.trace)) || samples.some(s=>!s.points ||
    manifest(s.cuts) !== s.inventory || new Set(s.cuts.map(c=>c.cut)).size !== s.points ||
    s.cuts.some(c=>!(c.cut>=1 && c.cut<=s.points))) ? "Incomplete earlier history" : undefined;
  const describe = c=>"run "+c.trace+", "+c.state+" after input "+c.after+" ("+c.phase+", "+c.mode+")";
  const suffix = rows.filter(c=>c.mode === "continue");
  const queued = rows.filter(c=>c.queued);
  const checks = [
    sampledCheck("continuation",suffix,missing ?? (suffix.some(c=>c.suffix) ? undefined : "No nonempty earlier suffix"),describe),
    sampledCheck("recovery",rows.filter(c=>c.mode === "pump" || c.mode === "delayed"),missing,describe)
  ];
  if (fifo) checks.push(sampledCheck("deferred",queued,missing ??
    (queued.some(c=>c.released) ? undefined : "No earlier queued input released after restart"),describe));
  return checks;
}

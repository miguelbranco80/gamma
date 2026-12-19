// Two ordinary executions of the same synthesized inputs. Deliver the
// later caller inputs *before* the releasing decision, using the real
// inbox. Another connection sees only the old or committed group.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { requireThat,same } from "../model/load.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { snapshot } from "./replay.mjs";

function read(db) {
  const rows = name=>db.prepare("SELECT * FROM "+name+" ORDER BY rowid").all().map(r=>({...r}));
  return {state:rows("envelopes"),commands:rows("outbox"),timers:rows("timers"),
    inbox:rows("deferred_inbox"),consumed:rows("consumed_events")};
}

const queued = ({kind,payload})=>JSON.parse(JSON.stringify({kind,payload}));

export async function deliverEarly(p,ref,{abort=false}={}) {
  const {first,size,run:direct} = ref;
  const last = first+size;
  const inputs = direct.history.map(h=>h.input);
  const batch = inputs.slice(first+1,last+1).map(i=>queued(i.event));
  const trigger = inputs[first], arrivals = new Map(), remainingInbox = [];
  const posted = ref.posted ?? batch.map(({kind},i)=>({kind,at:ref.guide[first+1+i].queuedAt,handled:first+1+i}));
  for (const {at,kind,handled} of posted) {
    requireThat(at > 0 && at <= first,"Unexpected deferral point");
    // A terminal entry stops replay. A leftover has no solver input.
    // Try an already validated payload of that kind, or a unit event.
    const msg = handled === undefined ? batch.find(e=>e.kind === kind) ?? {kind} : queued(inputs[handled].event);
    requireThat(msg.kind === kind,"Different queued event");
    if (handled === undefined) remainingInbox.push(msg);
    if (!arrivals.has(at)) arrivals.set(at,[]);
    arrivals.get(at).push(msg);
  }
  const dir = mkdtempSync(join(tmpdir(),"gamma-replay-"));
  const dbPath = join(dir,"run.db");
  const injected = new Error("Stop before final deferred publication");
  const outside = [], decisions = [], cuts = [], checkpoints = [];
  let reader,writer,active = false,prior,end,result,wake,reopenedWake;
  const witness = {dbPath,states:[],reboots:[],afterCommit(){
    if (active) outside.push(read(reader));
  }};
  const machine = {...p.machine,step(...args) {
    if (!active) return p.machine.step(...args);
    const i = decisions.length;
    const [state,event,,now] = args;
    requireThat(same(read(reader),prior),"Provisional group visible to another reader");
    if (i) cuts.push(snapshot(writer));
    const r = p.machine.step(...args);
    decisions.push(structuredClone({state,event,now,next:r.nextState,entered:!!r.entered}));
    if (abort && i === size) throw injected;
    return r;
  }};
  async function run(script) {
    reader = new DatabaseSync(dbPath,{readOnly:true});
    async function regular(i) {
      const r = await script.step(inputs[i]);
      requireThat(r.steps.length === 1 && !r.steps[0].ignored && !r.steps[0].deferred,"Different outer input");
      const cut = snapshot(script.store);
      requireThat(same(cut,direct.checkpoints[i]),"Different reference cut "+(i+1));
      checkpoints.push(cut);
    }
    const pending = [];
    for (let i=0;i<=first;i++) {
      for (const event of arrivals.get(i) ?? []) {
        pending.push(event);
        const early = {atMs:inputs[i-1].atMs,event:{...event,eventId:"queued-"+pending.length}};
        const {steps} = await script.step(early);
        const image = read(reader);
        requireThat(steps.length === 1 && steps[0].deferred && same(snapshot(script.store),checkpoints.at(-1)) &&
          image.consumed.some(r=>r.event_id === early.event.eventId) &&
          same(image.inbox.map(r=>JSON.parse(r.event_json)),pending),"Wrong deferred prefix");
      }
      if (i < first) await regular(i);
    }
    writer = script.store;
    if (trigger.event.attemptId) await script.claim([trigger.event]);
    prior = read(reader);
    active = true;
    try { result = await script.step(trigger); }
    finally { active = false; }
    requireThat(!abort && result.steps.length === size+1 && outside.length === size+1,"Wrong transaction length");
    const visible = read(reader);
    requireThat(same(visible.inbox.map(r=>JSON.parse(r.event_json)),remainingInbox) &&
      outside.every(image=>same(image,visible)),
      "A post-commit reader saw a partial transaction");
    cuts.push(snapshot(writer));
    requireThat(same(cuts,direct.checkpoints.slice(first,last+1)),"Different provisional or committed decisions");
    checkpoints.push(...cuts);
    for (let i=last+1;i<inputs.length;i++) await regular(i);
    end = read(reader);
    wake = script.wake();
  }
  try {
    try { await scriptedRun({...p,machine},run,{startMs:inputs[0].atMs,witness}); }
    catch (e) {
      if (!abort || e !== injected) throw e;
      end = read(reader);
      requireThat(!outside.length && same(prior,end),"Failed replay changed a durable row");
    }
    requireThat(decisions.length === size+1 && prior && end,"Missing decision observations");
    for (const [i,d] of decisions.entries()) {
      const before = direct.checkpoints[first+i-1], after = direct.checkpoints[first+i];
      requireThat(same(d.state,before.current.state) && same(d.next,after.current.state) &&
        d.now === trigger.atMs && same(queued(d.event),queued(inputs[first+i].event)) &&
        d.entered === direct.history[first+i].entered,"Different reaction at offset "+i);
      if (!abort) requireThat(result.steps[i].phase === (i ? "Replay" : "Step") &&
        result.steps[i].event === d.event.kind && !result.steps[i].deferred && !result.steps[i].ignored,
        "Wrong trace at offset "+i);
    }
    const reopened = new SqliteGammaStore({dbPath,bootId:"again",nowMs:()=>inputs.at(-1).atMs});
    try {
      requireThat(same(read(reopened.db),end),"Different transaction after reopen");
      if (!abort) reopenedWake = reopened.deriveWake("sample");
    }
    finally { reopened.close(); }
    const evidence = {prior,end,decisions,reopened:true,aborted:abort,observations:outside.length};
    if (abort) return evidence;
    const history = direct.history.map((h,i)=>arrivals.has(i) ? {...h,queued:arrivals.get(i)} :
      i > first && i <= last ? {...h,replay:true} : h);
    const final = checkpoints.at(-1);
    return {...evidence,steps:result.steps,run:{history,checkpoints,commands:final.commands,state:final.current.state,
      pending:final.pending,timers:final.timers,remainingInbox,wake,reopenedWake,reboots:witness.reboots,result:"committed",reopened:true}};
  } finally {
    reader?.close();
    rmSync(dir,{recursive:true,force:true});
  }
}

// Compare an ordinary schedule with the same inputs delivered early.
// A group consists of the releasing decision and every nested replay.
// All groups execute in order in the same store, with a second reader.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { requireThat,same } from "../model/load.mjs";
import { wakeProbe } from "./eligibility.mjs";
import { outboxJournal } from "./outbox.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { workerLog } from "./transport.mjs";
import { snapshot } from "./replay.mjs";

function read(db) {
  const rows = name=>db.prepare("SELECT * FROM "+name+" ORDER BY rowid").all().map(r=>({...r}));
  return {state:rows("envelopes"),commands:rows("outbox"),timers:rows("timers"),
    inbox:rows("deferred_inbox"),consumed:rows("consumed_events")};
}

const queued = ({kind,payload})=>JSON.parse(JSON.stringify({kind,payload}));
const inbox = image=>image.inbox.map(r=>JSON.parse(r.event_json));

function plan({guide,posted},inputs) {
  const batches = new Map(), arrivals = new Map();
  const scheduled = [];
  let first;
  for (const [i,d] of guide.entries()) {
    if (d.queuedAt === undefined) { first = i; continue; }
    requireThat(d.queuedAt > 0 && d.queuedAt <= first,"Unexpected deferral point");
    batches.set(first,i);
    scheduled.push({kind:d.event,at:d.queuedAt,handled:i});
  }
  requireThat(batches.size && guide.length === inputs.length,"Missing deferred history");
  const pending = new Set(scheduled.map(e=>e.handled));
  for (const {at,kind,handled} of posted ?? scheduled.toSorted((a,b)=>a.at-b.at)) {
    requireThat(at > 0 && at < inputs.length && guide[at].queuedAt === undefined,
      "Deferral outside a transaction boundary");
    if (handled !== undefined) requireThat(pending.delete(handled) && guide[handled].queuedAt === at,
      "Different release position");
    // A leftover has no solver input. Try a validated payload of the
    // same kind or a unit event. The runner must actually accept it.
    const sample = handled ?? scheduled.find(e=>e.kind === kind)?.handled;
    const event = sample === undefined ? {kind} : queued(inputs[sample].event);
    requireThat(event.kind === kind,"Different queued event");
    if (!arrivals.has(at)) arrivals.set(at,[]);
    arrivals.get(at).push({event,handled});
  }
  requireThat(!pending.size,"Missing queued input");
  return {arrivals,batches};
}

function checkGroup(group,direct,result) {
  const {first,last,decisions,aborted} = group;
  const inputs = direct.history.map(h=>h.input);
  requireThat(decisions.length === last-first+1 && (aborted || result.steps.length === decisions.length),
    "Wrong transaction length");
  for (const [i,d] of decisions.entries()) {
    const before = direct.checkpoints[first+i-1], after = direct.checkpoints[first+i];
    requireThat(same(d.state,before.current.state) && same(d.next,after.current.state) &&
      d.now === inputs[first].atMs && same(queued(d.event),queued(inputs[first+i].event)) &&
      d.entered === direct.history[first+i].entered,"Different reaction at offset "+i);
    if (!aborted) requireThat(result.steps[i].phase === (i ? "Replay" : "Step") &&
      result.steps[i].event === d.event.kind && !result.steps[i].deferred && !result.steps[i].ignored,
      "Wrong trace at offset "+i);
  }
}

export async function deliverEarly(p,ref,{abort=false}={}) {
  const direct = ref.run, inputs = direct.history.map(h=>h.input);
  const {arrivals,batches} = plan(ref,inputs);
  const lastRelease = [...batches.keys()].at(-1);
  const dir = mkdtempSync(join(tmpdir(),"gamma-replay-"));
  const dbPath = join(dir,"run.db");
  const injected = new Error("Stop before final deferred publication");
  const checkpoints = [], groups = [], outside = [], steps = [], actions = [];
  let reader,writer,active,end,wake,wakes,reopenedWake,serial = 0;
  let pending = [];
  const witness = {outbox:outboxJournal(),wake:wakeProbe(),dbPath,states:[],reboots:[],afterCommit(){
    if (active) outside.push(read(reader));
  }};
  const machine = {...p.machine,step(...args) {
    if (!active) return p.machine.step(...args);
    const {decisions,prior,first,last,aborted} = active;
    const [state,event,,now] = args;
    requireThat(same(read(reader),prior),"Provisional group visible to another reader");
    const r = p.machine.step(...args);
    // Defer again leaves this input in the queue for the next entry.
    if (r.deferred) return r;
    if (decisions.length) checkpoints.push(snapshot(writer));
    decisions.push(structuredClone({state,event,now,next:r.nextState,entered:!!r.entered}));
    if (aborted && decisions.length === last-first+1) throw injected;
    return r;
  }};
  let transport;
  async function run(script) {
    transport = script;
    reader = new DatabaseSync(dbPath,{readOnly:true});
    const messages = ()=>pending.map(p=>p.event);
    // These are the real caller arrivals and worker inputs. A handler
    // inside the transaction is never an extra input or a restart point.
    async function apply(input,position) {
      const result = await script.step(input);
      const {inbox,consumed} = read(reader);
      actions.push(structuredClone({input,position,steps:result.steps,inbox,consumed}));
      return result;
    }
    for (let i=0;i<inputs.length;i++) {
      for (const item of arrivals.get(i) ?? []) {
        pending.push(item);
        const early = {atMs:inputs[i-1].atMs,event:{...item.event,eventId:"queued-"+(++serial)}};
        const {steps} = await apply(early,i-1);
        const image = read(reader);
        requireThat(steps.length === 1 && steps[0].deferred && same(snapshot(script.store),checkpoints.at(-1)) &&
          image.consumed.some(r=>r.event_id === early.event.eventId) &&
          same(inbox(image),messages()),"Wrong deferred prefix");
      }
      if (!batches.has(i)) {
        const r = await apply(inputs[i],i);
        requireThat(r.steps.length === 1 && !r.steps[0].ignored && !r.steps[0].deferred,"Different outer input");
        const cut = snapshot(script.store);
        requireThat(same(cut,direct.checkpoints[i]) && same(inbox(read(reader)),messages()),
          "Different reference cut "+(i+1));
        checkpoints.push(cut);
        continue;
      }
      const first = i, last = batches.get(first);
      const trigger = inputs[first];
      if (trigger.event.attemptId) await script.claim([trigger.event]);
      writer = script.store;
      outside.length = 0;
      active = {first,last,prior:read(reader),aborted:abort && first === lastRelease,decisions:[]};
      const group = active;
      groups.push(group);
      let result;
      try { result = await apply(trigger,last); }
      finally { active = undefined; }
      checkGroup(group,direct,result);
      pending = pending.filter(m=>m.handled === undefined || m.handled > last);
      const visible = read(reader);
      group.observations = outside.length;
      requireThat(same(inbox(visible),messages()) && outside.length === last-first+1 &&
        outside.every(image=>same(image,visible)),"A post-commit reader saw a partial transaction");
      checkpoints.push(snapshot(writer));
      requireThat(same(checkpoints.slice(first),direct.checkpoints.slice(first,last+1)),
        "Different provisional or committed decisions");
      steps.push(...result.steps);
      i = last;
    }
    end = read(reader);
    wake = script.wake();
  }
  try {
    try { await scriptedRun({...p,machine},run,{startMs:inputs[0].atMs,witness}); }
    catch (e) {
      if (!abort || e !== injected) throw e;
      end = read(reader);
      const group = groups.at(-1);
      checkGroup(group,direct);
      group.observations = outside.length;
      requireThat(!outside.length && same(group.prior,end),"Failed replay changed a durable row");
    }
    requireThat(groups.length === batches.size && end && (!abort || groups.at(-1).aborted && !wake),
      "Missing deferred group");
    const reopened = new SqliteGammaStore({dbPath,bootId:"again",nowMs:()=>inputs.at(-1).atMs});
    try {
      requireThat(same(read(reopened.db),end),"Different transaction after reopen");
      if (!abort) {
        reopenedWake = reopened.deriveWake("sample");
        transport = workerLog(reopened,transport);
        wakes = witness.wake.reopen(reopened);
      }
    }
    finally { reopened.close(); }
    const evidence = {end,reopened:true,aborted:abort,groups};
    if (abort) return evidence;
    const history = direct.history.map((h,i)=>arrivals.has(i) ? {...h,queued:arrivals.get(i).map(m=>m.event)} :
      ref.guide[i].queuedAt !== undefined ? {...h,replay:true} : h);
    const final = checkpoints.at(-1);
    return {...evidence,steps,run:{history,checkpoints,actions,transport,wakes,commands:final.commands,state:final.current.state,
      pending:final.pending,timers:final.timers,remainingInbox:inbox(end),wake,reopenedWake,reboots:witness.reboots,
      result:"committed",reopened:true}};
  } finally {
    reader?.close();
    rmSync(dir,{recursive:true,force:true});
  }
}

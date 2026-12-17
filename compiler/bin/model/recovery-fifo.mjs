// Use the two simultaneous callers from a checked, uninterrupted read.
// Start a new worker, deliver both under its live claim and kill it before
// answering. Retry the *same* read on separate cold images. An old answer
// is stale even when its body is identical to the new one.
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {sameValue as same} from "../../../runtime/src/index.ts";
import {decideEarly} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {hash,requireThat} from "./load.mjs";
import {session} from "./recovery.mjs";
import {outbox} from "./replay-commands.mjs";

const answer=t=>t.inputs.at(-1).event;
const reply=({kind,payload})=>({tag:kind.split("::")[1],...(payload===undefined?{}:{value:payload})});
const ordinary=e=>e.source.readonly && e.source.attemptId===1 && e.source.claimGen===1 &&
  !e.schedule.beforeTimers.length && e.schedule.handoffAtMs===0 && e.schedule.nextAttemptId===2 &&
  e.inputs.length===2 && e.inputs[0].init && e.inputs.every(i=>i.atMs===0) &&
  !/::(Expired|TimedOut|UncertainCrash)$/.test(answer(e).kind);

// Some tags finish immediately. They have no caller rule and therefore
// no buffered witness of their own. Run the same pair with this answer on
// a fresh model and real SQLite first, including the unvisited suffix.
async function alternate(p,group,examples) {
  if (group.length>1) return;
  const [{trial:first,example:prior}]=group;
  const example=examples.find(e=>e.terminal && same(e.source,prior.source) &&
    same(e.inputs[0],prior.inputs[0]) && !same(answer(e),answer(first)));
  if (!example) return;
  const inputs=first.inputs.with(-1,example.inputs[1]),path=[];
  for (const input of inputs) {
    const step=decideEarly(p,path.at(-1)?.frame,input);
    requireThat(step,"Rejected terminal answer with the same deferred callers");
    path.push(step);
  }
  const {batch,requests:outbox,commits}=await eventTransaction(p,path,0,{validation:true});
  const {state,views}=commits.at(-1);
  requireThat(same(state,example.state) && same(views,example.views) && batch.order.length===1 &&
    same(batch.inbox,first.batch.before),"A terminal answer changed the retained buffered pair");
  if (!batch.emits.length) group.push({trial:{inputs,batch,state,views,outbox},example});
}

async function interrupt(p,{trial,example},fromFifo) {
  const {source}=example, {kind,attemptId,status,...body}=source;
  const [{init:args},a,b]=trial.inputs;
  const path=[{atMs:0,confirmed:{kind,attemptId},replies:[reply(answer(trial))],earlier:[a.event,b.event]}];
  let index=0, target;
  const stop=new Error("End of buffered prefix");
  const run=session(p,{hit(cut,info) {
    index++;
    if (cut==="created") return;
    const image=run.snapshot();
    requireThat(cut==="read-in-flight" && info.kind===kind && info.state===example.prior.tag &&
      same(info.claim,{instanceId:"sample",kind,attemptId,...body}) &&
      same(info.redeliver,[answer(trial)]) && image.saved.buffered===2 &&
      same(image.saved.work,[{...source,status:"Dispatched"}]) && same(image.saved.state,example.prior),
      "Different interrupted read or buffered callers");
    target={args,path,cut,kind,state:info.state,claim:info.claim,index,fromFifo,checkpoint:hash(JSON.stringify(image))};
    throw stop;
  }});
  try {
    run.start(args);
    await run.apply(path[0]);
  } catch (e) { if (e!==stop) throw e; }
  finally { run.close(); }
  requireThat(target,"No interrupted read under the caller pair");
  return target;
}

export async function fifoCrashes(compiler,file,p,cases,bounds,gaps) {
  if (p.writer || cases.length>=bounds.crashes || !Object.values(p.machine.source.states).some(s=>
    s.defer.some(e=>p.machine.inputs.events.has(e)) && Object.keys(s.on).some(e=>
      p.layout.operations[e.split("::")[0]]?.mode==="read"))) return [];
  const {checkedRemoteRules,remoteRules}=await import("./remote-rules.mjs");
  const report=await remoteRules(compiler,file,p.digest);
  requireThat(report?.status!=="disagreement","Buffered example disagreed with execution during crash discovery");
  const rows=checkedRemoteRules(report,p.digest), groups=new Map();
  for (const row of rows) for (const trial of row.buffered??[]) {
    const example=row.examples[trial.example];
    if (!ordinary(example) || trial.inputs.length!==4 || trial.inputs.some(i=>i.atMs!==0) ||
        trial.batch.emits.length || same(...trial.batch.before)) continue;
    const key=JSON.stringify([example.source,trial.inputs.slice(0,-1)]);
    if (Buffer.byteLength(key)+Buffer.byteLength(JSON.stringify(answer(trial)))>32768) continue;
    const group=groups.get(key)??[];
    if (group.length<2 && !group.some(x=>same(answer(x.trial),answer(trial)))) {
      group.push({trial,example});
      groups.set(key,group);
    }
  }
  // Leave every ordinary case intact. Spend spare slots first on two
  // different answers to one handoff, then on different caller kinds.
  const priority=g=>g.length===2?0:new Set(g[0].trial.batch.before.map(t=>t.kind)).size===2?1:2;
  const chosen=[], examples=rows.flatMap(r=>r.examples.filter(ordinary));
  for (const group of [...groups.values()].sort((a,b)=>priority(a)-priority(b))) {
    if (cases.length>=bounds.crashes || chosen.length===4) {
      gaps.add("Additional buffered read interruptions beyond the limit");
      break;
    }
    await alternate(p,group,examples);
    cases.push(await interrupt(p,group[0],chosen.length));
    chosen.push(group);
  }
  return chosen;
}

// Re-read complete SQL ledgers, including cancelled work and alarms,
// through a separate connection. Public values alone cannot detect a
// lost inactive generation, duplicate receipt or retained caller.
function persisted(dir,p,example,trial,after) {
  const db=new DatabaseSync(join(dir,"gamma.sqlite"),{readOnly:true});
  try {
    const rows=outbox({store:{db}});
    const alarms=db.prepare("SELECT timer_id AS id, instance_id AS owner, name, due_at_ms AS due, status FROM timers ORDER BY timer_id").all();
    const inbox=db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all().map(r=>JSON.parse(r.event_json));
    const receipt=db.prepare("SELECT event_id FROM consumed_events ORDER BY rowid").all().map(r=>r.event_id);
    const env=db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
    const revision=1+(after?trial.batch.order.filter(d=>!d.deferred).length:0);
    const state=after?trial.state:example.prior;
    requireThat(env && env.ver===revision && env.schema_ver===p.machine.version &&
      env.is_terminal===Number(p.machine.terminalTags.has(state.tag)) && env.next_attempt_id===rows.length+1 &&
      same(JSON.parse(env.state_json),state) && same(JSON.parse(env.context_json),example.context) &&
      same(receipt,trial.inputs.slice(1,3).map(i=>i.event.eventId)) &&
      ["outbox","deferred_inbox","consumed_events"].every(name=>
        !db.prepare("SELECT 1 FROM "+name+" WHERE instance_id<>'sample' LIMIT 1").get()),
      "Different durable state or receipts on the buffered restart");
    requireThat(same(inbox,after?trial.batch.inbox:trial.batch.before) && same(alarms,after?trial.batch.alarms:[]) &&
      same(rows,after?trial.outbox.map(q=>q.attemptId===1?{...q,claimGen:2}:q):[{...example.source,status:"Dispatched"}]),
      "Different inbox, alarms or requests on the buffered restart");
    return {inbox,alarms,outbox:rows};
  } finally { db.close(); }
}

export async function recoverFifo(p,root,restart,group,copyImage) {
  let checks;
  const outcomes=[];
  for (const {trial,example} of group) {
    const dir=join(root,"fifo-"+outcomes.length), order=[];
    copyImage(root,dir);
    // The trace can omit a still-deferred input. Observe every payload
    // at the actual generated step, including ignored callers.
    const machine={...p.machine,step(...args) {
      const [prior,event,,atMs]=args, input={...event};
      if (input.payload===undefined) delete input.payload;
      const out=p.machine.step(...args), phase=event.attemptId?"Step":"Replay";
      const deferred=!!out.deferred;
      const ignored=!deferred && !Object.hasOwn(p.machine.source.states[prior.tag].on,event.kind);
      order.push(structuredClone({phase,input,atMs,entered:out.entered,deferred,next:out.nextState,
        queued:out.outboxCmds.map(q=>q.attemptId),...!deferred && {ignored}}));
      return out;
    }};
    const run=session({...p,machine},{dir,restart});
    try {
      run.start();
      persisted(dir,p,example,trial,false);
      await run.apply({atMs:0,reclaimed:true,replies:[reply(answer(trial))]});
      requireThat(same(run.checks,[{event:restart.redeliver[0],activeGeneration:2}]),
        "Different stale answer after reclaiming the buffered read");
      checks=run.checks;
      const saved=run.saved(), expected=structuredClone(trial.batch.order);
      expected[0].input.claimGen=2;
      requireThat(same(order,expected) && same(saved.state,trial.state) && same(saved.views,trial.views),
        "The buffered restart changed a caller, decision or committed view");
      const rows=persisted(dir,p,example,trial,true);
      outcomes.push({reason:"after buffered reply",trace:run.trace,...saved,
        fifo:{sameAnswer:same(answer(trial),restart.redeliver[0]),order,...rows}});
    } finally { run.close(); }
  }
  return {prefixes:outcomes.length,resumedPrefixes:0,echoPrefixes:0,followPrefixes:0,checks,outcomes};
}

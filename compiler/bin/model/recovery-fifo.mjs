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
import {inputs,session} from "./recovery.mjs";
import {accepts,examples} from "./sample-values.mjs";
import {outbox} from "./replay-commands.mjs";

const answer=t=>t.inputs.at(-1).event;
const reply=({kind,payload})=>({tag:kind.split("::")[1],...(payload===undefined?{}:{value:payload})});
// Generate finite inputs from the declared wire shapes, never from a
// proposed property. Each retained schedule has to execute independently
// on the uninterrupted SQLite runner before it can seed an interruption.
async function candidates(p,gaps) {
  const [init]=inputs(p,1), first=decideEarly(p,null,{init,atMs:0});
  if (!first || first.frame.timers.length || first.frame.pending.length!==1) return [];
  const {state,context,pending:[request]}=first.frame;
  if (!request.readonly || request.attemptId!==1) return [];
  const callers=p.machine.source.states[state.tag].defer.filter(k=>p.machine.inputs.events.has(k));
  const variants=callers.map(kind=>{
    const fields=examples(p,p.layout.events[kind],3,[init]);
    return fields.map(payload=>({kind,...payload!==undefined && {payload}}));
  }).flat();
  const replies=[];
  for (const [tag,type] of Object.entries(p.layout.operations[request.kind].replies)) {
    if (["Expired","TimedOut","UncertainCrash"].includes(tag)) continue;
    for (const payload of examples(p,type,12,[init,request.payload])) {
      const event={kind:request.kind+"::"+tag,attemptId:1,claimGen:1,...payload!==undefined && {payload}};
      if (accepts(()=>p.machine.protocol.exchange(request.kind,request.payload,context,{tag,...payload!==undefined && {value:payload}})))
        replies.push(event);
    }
  }
  const groups=new Map(), orders=new Map();
  let budget=512;
  outer: for (const a of variants) for (const b of variants) {
    if (same(a,b)) continue;
    const path=[first];
    for (const event of [a,b]) {
      const step=decideEarly(p,path.at(-1).frame,{atMs:0,event:{...event,eventId:"input-"+path.length}});
      if (!step?.steps[0]?.deferred) continue outer;
      path.push(step);
    }
    const results=[];
    for (const event of replies) {
      if (--budget<0) { gaps.add("Additional deferred schedules beyond 512 probes"); break outer; }
      const step=decideEarly(p,path[2].frame,{atMs:0,event});
      if (step) results.push(step);
    }
    for (const main of results) {
      if (main.steps.length<3 || p.machine.terminalTags.has(main.frame.state.tag)) continue;
      const key=JSON.stringify([a.kind,b.kind,main.frame.state.tag]);
      // Prefer pairs for which reversing the *same* two inputs changes
      // the result. A distinct payload alone need not expose reordering.
      const reversed=orders.get(JSON.stringify([b,a,main.input]));
      const different=results.find(s=>p.machine.terminalTags.has(s.frame.state.tag)) ??
        results.find(s=>!same(s.frame.state,main.frame.state));
      const candidate={key,main,different,path};
      orders.set(JSON.stringify([a,b,main.input]),candidate);
      if (!groups.has(key)) groups.set(key,candidate);
      if (reversed && !same(reversed.main.frame.state,main.frame.state)) {
        groups.set(key,candidate);
        groups.set(reversed.key,reversed);
      }
    }
  }
  const schedules=[];
  for (const {path,main,different} of groups.values()) {
    const group=[];
    for (const end of [main,different].filter(Boolean)) {
      const steps=[...path,end];
      const {batch,requests:outbox,commits}=await eventTransaction(p,steps,0,{validation:true});
      if (batch.emits.length) break;
      const {state:next,views}=commits.at(-1);
      const trial={inputs:steps.map(s=>s.input),batch,state:next,views,outbox};
      const example={source:outbox[0],prior:state,context};
      group.push({trial,example});
    }
    if (group.length) schedules.push(group);
  }
  return schedules;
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
  const groups=await candidates(p,gaps);
  const chosen=[];
  for (const group of groups) {
    if (cases.length>=bounds.crashes || chosen.length===4) {
      gaps.add("Additional buffered read interruptions beyond the limit");
      break;
    }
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

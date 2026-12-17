// Prefixes are suggestions only. Start from an empty file and actually
// reach a committed result before testing the generated managed client.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {InstanceAlreadyExistsError} from "../../../runtime/src/index.ts";
import {actions,advance,starts} from "./decision-model.mjs";
import {requireThat,same} from "./load.mjs";
import {readAnswer} from "./read-formula.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {examples} from "./sample-values.mjs";
import {scriptedRun} from "./scripted-run.mjs";

const bounds={runs:4,steps:8,callers:4,arguments:1,payloads:1,decisions:48,replay:2,elapsedMs:86400000};
const id="sample";
const check=(ok,msg)=>{ if (!ok) throw new RequestMismatch(msg); };
const crash=inputs=>inputs.some(i=>i.event?.kind.endsWith("::UncertainCrash"));

function seeds(p,e,gaps) {
  const paths=new Map(), tags=p.machine.terminalTags;
  function offer(tag,inputs) {
    if (!tags.has(tag) || !inputs?.[0]?.init || inputs.length>bounds.steps) return;
    if (!paths.has(tag) || crash(inputs) && !crash(paths.get(tag))) paths.set(tag,inputs);
  }
  for (const r of e.replyTables?.rows??[]) for (const s of r.samples??[])
    offer(s.state,s.trace.map(({from,...input})=>input));
  for (const evidence of [e.replyAssignments,e.eventRules]) for (const r of evidence?.rows??[])
    for (const s of r.examples??[]) offer(s.state?.tag,s.inputs);
  // A machine can finish by caller alone, without a reply table.
  const queue=[{path:[]}], visited=new Set();
  let decisions=0;
  try {
    for (const {frame,path} of queue) {
      if (path.length>=bounds.steps || paths.size>=Math.min(tags.size,bounds.runs)) break;
      for (const input of frame?actions([p],[frame],bounds,gaps):starts([p],bounds)) {
        if (++decisions>bounds.decisions) { gaps.add("decisions"); return paths; }
        if (input.event?.kind.endsWith("::TimedOut") && input.atMs===frame.now) continue;
        let next;
        try { next=advance(p,frame,input,undefined,()=>{}).frame; }
        catch { continue; }
        if (!next) continue;
        const tag=next.state.tag, inputs=[...path,input];
        if (tags.has(tag)) offer(tag,inputs);
        else if (!visited.has(tag)) {
          visited.add(tag);
          queue.push({frame:next,path:inputs});
        }
      }
    }
  } catch (err) { gaps.add(err.message.slice(0,120)); }
  return paths;
}

function snapshot(p,store,read,answers) {
  const {machine:m}=p;
  const row=store.db.prepare(`SELECT schema_ver,ver,is_terminal,state_json,context_json,machine_name
    FROM envelopes JOIN machine_owners ON instance_id=id WHERE id=?`).get(id);
  check(!store.db.isTransaction && row?.schema_ver===m.version && row.is_terminal===1 &&
    row.machine_name===m.name && !store.listActiveInstanceIds(m.name).includes(id) &&
    !store.db.prepare("SELECT 1 FROM outbox WHERE instance_id=? AND status IN ('Pending','Dispatched')").get(id) &&
    !store.db.prepare("SELECT 1 FROM timers WHERE instance_id=? AND status='Active'").get(id),
    "Terminal commit did not retire earlier work");
  const state=JSON.parse(row.state_json);
  check(m.terminalTags.has(state.tag) && same(state,read?.state) && row.ver===read.version &&
    row.schema_ver===read.schemaVer && read.wake.kind==="Blocked","Terminal read differs from SQLite");
  const views=Object.fromEntries(answers.map(({view,arms})=>{
    const arm=arms.find(a=>a.state===state.tag);
    let actual;
    try { actual=p.views[view](read.state); }
    catch (err) { throw new RequestMismatch("Proved terminal read failed for "+view+" · "+err.message); }
    check(arm && same(actual,readAnswer(arm.evidence.formula,state)),"Different terminal answer for "+view);
    return [view,actual];
  }));
  return {state,views,revision:row.ver,context:JSON.parse(row.context_json)};
}

function callers(p,inputs) {
  const events=[];
  for (const kind of [...p.machine.inputs.events].slice(0,bounds.callers)) {
    const choices=examples(p,p.layout.events[kind],2,[inputs[0].init]);
    if (!choices.length) continue;
    const earlier=inputs.find(i=>i.event?.kind===kind);
    const first=earlier?earlier.event.payload:choices[0];
    const make=payload=>payload===undefined?{kind}:{kind,payload};
    const event=make(first), changed=make(choices.find(x=>!same(x,first)));
    p.machine.protocol.event(event);
    const row={event};
    if (changed.payload!==undefined) {
      p.machine.protocol.event(changed);
      row.changed=changed;
    }
    events.push(row);
  }
  return events;
}

async function trial(p,create,answers,inputs,tag,dbPath) {
  const witness={dbPath,states:[],reboots:[]};
  const before=await scriptedRun(p,async run=>{
    const trace=[];
    for (const input of inputs) {
      const {delivered}=await run.step(input);
      trace.push({atMs:input.atMs,...delivered});
    }
    requireThat(run.state().tag===tag,"Proposed terminal not reached");
    const observe=()=>snapshot(p,run.store,{...run.store.getState(id),wake:run.wake()},answers);
    const saved=observe();
    await run.finish(true);
    check(same(saved,observe()),"A late sibling changed the committed terminal result");
    const retired=run.calls.filter(c=>!run.store.ownsClaim(c))
      .map(({attemptId,claimGen,kind})=>({attemptId,claimGen,kind:kind+"::TimedOut"}))
      .filter(r=>p.machine.inputs.replies.has(r.kind));
    const alarms=run.store.db.prepare("SELECT name, timer_id AS timerId, due_at_ms AS at FROM timers WHERE instance_id=? ORDER BY timer_id").all(id);
    for (const {name:kind,timerId,at} of alarms) retired.push({kind,timerId,payload:{at}});
    return {...saved,trace,retired,reboots:witness.reboots};
  },{witness,startMs:inputs[0].atMs});

  const {state,views,revision,context}=before;
  const attempts=callers(p,inputs);
  const init=inputs[0].init;
  const changed=examples(p,["record",p.layout.args],2).find(x=>!same(x,init));
  // The first fresh caller ID can be consumed at a terminal. Try the
  // same ID with changed data on another boot and a new ID as well.
  const now=Math.max(inputs.at(-1).atMs,...before.retired.filter(r=>r.timerId).map(r=>r.payload.at));
  let comparisons=0;
  for (const boot of [1,2]) {
    const client=create({db:dbPath,bootId:"final-"+boot,exclusiveRecovery:true,externals:{},
      nowMs:()=>now});
    try {
      const {store,runner}=client;
      function unchanged() {
        check(same(snapshot(p,store,client.get(id),answers),{state,views,revision,context}),
          "Stored terminal result changed after completion");
        comparisons++;
      }
      unchanged();
      store.upgrade(p.machine);
      unchanged();
      let refused=false;
      try { client.create(id,changed??init); }
      catch (err) { if (!(err instanceof InstanceAlreadyExistsError)) throw err; refused=true; }
      check(refused,"A repeated create replaced the terminal instance");
      unchanged();
      const send=(event,duplicate)=>{
        const got=runner.dispatch(id,event);
        check(got.accepted===!duplicate && got.duplicate===duplicate && !got.deferred &&
          got.version===revision && same(got.state,state) && !got.emits.length,
          "Unexpected terminal delivery result for "+event.kind);
        unchanged();
      };
      for (const [i,{event,changed}] of attempts.entries()) {
        const eventId="final-"+i;
        if (boot===1) send({...event,eventId},false);
        else {
          send({...event,eventId},true);
          if (changed) send({...changed,eventId},true);
          send({...(changed??event),eventId:eventId+"-new"},false);
        }
      }
      for (const reply of before.retired) send(reply,true);
      const stats=await runner.pump(id);
      check(Object.values(stats).every(n=>n===0),"A terminal pump performed work");
      unchanged();
    } finally { await client.close(); }
  }
  return {...before,attempts,changed,comparisons};
}

export async function reopenFinals(p,fresh,create,answers,e) {
  const samples=[],gaps=new Set();
  const result={bounds,samples,scope:"Fresh scripted SQLite commits with simulated adapters and clocks. Two managed reopens per example. A reboot in the prefix denotes recovery of an abandoned write."};
  if (p.machine.source.task || typeof create!=="function")
    return {...result,status:"unsupported",gaps:["This replay requires an ordinary machine client. Task service admission is separate."]};
  const paths=seeds(p,e,gaps);
  for (const [tag,inputs] of [...paths].slice(0,bounds.runs)) {
    const dir=mkdtempSync(join(tmpdir(),"gamma-final-"));
    try { samples.push(await trial(fresh,create,answers,inputs,tag,join(dir,"instance.db"))); }
    catch (err) {
      if (err instanceof RequestMismatch) throw err;
      gaps.add(tag+" · "+err.message.slice(0,120));
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  result.status=samples.length?"sampled":"unreached";
  result.unobserved=[...p.machine.terminalTags].filter(t=>!samples.some(s=>s.state.tag===t));
  result.gaps=[...gaps];
  return result;
}

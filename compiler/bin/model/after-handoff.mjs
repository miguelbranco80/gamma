// One more transaction on a path that reached a real outbox request.
// An earlier sample can have a different enforcement context. Recreate
// the entire example on both builds before reporting a difference.
import { comparePath } from "./bound-replay-store.mjs";
import { actions } from "./decision-model.mjs";
import { decision } from "./guided-replay.mjs";
import { valid } from "./source-inputs.mjs";

const bounds = { starts:8, steps:9, decisions:256, replays:24, payloads:4, replay:2, elapsedMs:30*86400000 };

export function handoffs(e) {
  const items = new Map();
  function remember(trace,source,index) {
    if (!trace || trace.length<2 || trace.length>bounds.steps || trace[0].atMs!==0 ||
        !trace[0].init || trace.at(-1).atMs>bounds.elapsedMs) return;
    const key = JSON.stringify(trace);
    if (!items.has(key) && items.size<bounds.starts) items.set(key,{trace,source,index});
  }
  for (const source of ["currentCutoffs","previousCutoffs"]) {
    const evidence = e[source];
    if (evidence?.status!=="analyzed") continue;
    for (const [i,trace] of evidence.traces.entries()) remember(trace,source,i);
  }
  if (e.currentAnswers?.status==="analyzed") {
    for (const [i,t] of e.currentAnswers.traces.entries()) {
      if (!t.recovery && t.call && t.trace?.length>2) remember(t.trace.slice(0,-1),"currentAnswers",i);
    }
  }
  return [...items.values()];
}

export async function afterHandoff(versions,starts,tried) {
  const gaps = new Set();
  const x = {starts:0,decisions:0,replays:0,completed:0,rejected:0};
  const result = {bounds,explored:x,status:"no-replay",programs:versions.map(p=>p.info)};
  const full = ()=>x.replays>=bounds.replays || x.decisions+2>bounds.decisions;
  function advance(frames,input) {
    if (full() || !versions.every(p=>valid(p,input))) return;
    x.decisions+=2;
    try {
      const steps = versions.map((p,i)=>decision(p,frames[i],input));
      if (steps.every(s=>s.frame)) return {frames:steps.map(s=>s.frame),step:{input,...steps[1]}};
    } catch (err) { result.firstRejection??=err.message.slice(0,200); }
    x.rejected++;
  }
  for (const {trace,source,index} of starts) {
    if (full()) break;
    x.starts++;
    const path = [];
    let frames = [];
    for (let input of trace) {
      if (input.event?.timerId!==undefined) {
        const {kind,payload} = input.event;
        const slot = frames[1].timers.findIndex(t=>t.name===kind && t.due===payload.at);
        if (slot<0) break;
        input = {...input,event:{...input.event,timerId:slot+1}};
      }
      const next = advance(frames,input);
      if (!next) break;
      frames = next.frames;
      path.push(next.step);
    }
    if (path.length!==trace.length || !frames.every(f=>f.pending.length)) continue;
    try {
      for (const input of actions(versions,frames,bounds,gaps)) {
        if (full()) break;
        if (input.event.kind.endsWith("::UncertainCrash")) continue;
        const next = advance(frames,input);
        if (!next) continue;
        const sample = [...path,next.step], key = JSON.stringify(sample.map(s=>s.input));
        if (tried.has(key)) continue;
        tried.add(key);
        x.replays++;
        try {
          const change = await comparePath(...versions,sample);
          x.completed++;
          result.status = "sampled";
          if (change) return {...result,status:"changed",change:{...change,seed:{source,index}},gaps:[...gaps]};
        } catch (err) {
          gaps.add("unreplayed");
          result.firstRejection??=err.message.slice(0,200);
        }
      }
    } catch (err) {
      gaps.add("follow-up inputs");
      result.firstRejection??=err.message.slice(0,200);
    }
  }
  if (full()) gaps.add("execution budget");
  return {...result,gaps:[...gaps]};
}

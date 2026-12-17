// A known exchange proposes a prefix, never an invariant. Continue from
// the generated pending requests and timers. Run every selected history
// in its own guarded store, including all checks before the first write.
import { ContractError } from "../../../runtime/src/index.ts";
import { actions, starts } from "./decision-model.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { same } from "./load.mjs";
import { change, observingInputs } from "./receipt-run.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, valid } from "./source-inputs.mjs";
import { path } from "./token-write-history.mjs";

function check(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

function prefixes(x,operation,bounds) {
  const runs=new Map();
  function use(run) {
    if (run?.write?.kind!==operation || run.inputs?.length>bounds.steps) return;
    const k=JSON.stringify(run.inputs);
    if (!runs.has(k)) runs.set(k,run);
  }
  for (const row of x?.tokenPairs?.rows??[]) if (row.operation===operation && !row.fixedReply) {
    use(row.before); use(row.after);
  }
  const selected=[...runs.values()];
  for (const row of x?.rows??[]) if (row.operation===operation) {
    use(row.example);
    for (const run of row.recordTraces??[]) use(run);
    for (const pair of row.pairs??[]) { use(pair.before); use(pair.after); }
  }
  const all=[...runs.values()];
  const repeats=run=>run.others.filter(c=>c.kind===operation).length;
  const longest=all.sort((a,b)=>repeats(b)-repeats(a))[0];
  return [...new Set([...selected,longest,...all].filter(Boolean))].slice(0,bounds.prefixes);
}

// A shortest control path is a heuristic for the search only. The
// universal questions still include all routes and all issuing sites.
function distances(plan,operation) {
  const d=new Map();
  let changed;
  do {
    changed=false;
    for (const h of plan.handlers) for (const r of h.routes) {
      const n=r.sends.some(s=>s.operation===operation) ? 1 : 1+(d.get(r.to)??Infinity);
      if (n<(d.get(h.from)??Infinity)) { changed=true; d.set(h.from,n); }
    }
  } while (changed);
  return d;
}

function propose(p,seed,operation,distance,bounds,stats,gaps) {
  const trace=[];
  let end=0;
  const writes=step=>step.queued[0].filter(c=>c.kind===operation);
  function next(input) {
    if (stats.decisions>=bounds.decisions) { gaps.add("write decision budget"); return; }
    const frame=trace.at(-1)?.frame, event=input.event;
    if (input.claimAtMs!==undefined || input.atMs>bounds.elapsedMs || !valid(p,input) ||
        /::(Expired|UncertainCrash)$/.test(event?.kind)) return;
    // The model numbers live timers by position. SQLite assigns durable
    // ids on entry. commitStep checks and retires the actual due id.
    if (event?.timerId) {
      const index=frame?.timers.findIndex(t=>t.name===event.kind && t.due===event.payload.at);
      if (!(index>=0)) return;
      input={...input,event:{...event,timerId:index+1}};
    }
    if (event?.attemptId && !frame?.pending.some(c=>c.attemptId===event.attemptId &&
      c.kind===event.kind.split("::")[0] && event.claimGen===1)) return;
    stats.decisions++;
    let step;
    try { step=decision(p,frame,input); }
    catch (error) {
      if (error instanceof ContractError) { stats.guarded++; return; }
      if (!fault(error)) throw error;
      stats.rejected++;
      return;
    }
    if (!step.frame || step.frame.waiting || step.steps.length!==1 || step.steps[0].deferred || step.steps[0].ignored) return;
    return {...step,input,from:frame?.state.tag??null};
  }
  for (const input of structuredClone(seed.inputs)) {
    const step=next(input);
    if (!step) return;
    trace.push(step);
    if (writes(step).length) end=trace.length;
  }
  if (seed.write && (!end || end!==trace.length ||
      !writes(trace.at(-1)).some(c=>c.attemptId===seed.write.attemptId)))
    throw new RequestMismatch("An exchange did not reproduce its issuing decision");
  for (let j=0;j<bounds.suffix && stats.decisions<bounds.decisions;j++) {
    const {frame}=trace.at(-1);
    if (!distance.has(frame.state.tag)) break;
    const choices=[];
    for (const input of actions([p],[frame],bounds,gaps)) {
      if (stats.decisions>=bounds.decisions) break;
      const {event}=input;
      if (event.kind.endsWith("::TimedOut") && input.atMs!==frame.now+
        frame.pending.find(c=>c.attemptId===event.attemptId)?.timeoutMs) continue;
      const step=next(input);
      if (!step) continue;
      const rank=writes(step).length ? 0 : distance.get(step.frame.state.tag);
      if (rank!==undefined && (!rank || !same(frame.state,step.frame.state))) choices.push({step,rank});
    }
    const best=choices.sort((a,b)=>a.rank-b.rank)[0];
    if (!best) break;
    trace.push(best.step);
    if (!best.rank) end=trace.length;
  }
  return end ? trace.slice(0,end) : undefined;
}

async function replay(p,operation,trace,seed) {
  const inputs=[], machine=observingInputs(p.machine,inputs);
  return scriptedRun({...p,machine},async run=>{
    const issued=[], writes=[], expected=[];
    for (const [step,t] of trace.entries()) {
      const actual=await commitStep(run,t,check);
      expected.push({atMs:t.input.atMs,...actual});
      check(same(run.state(),t.frame.state) && same(run.store.getContext("sample"),t.frame.context) &&
        same(inputs,expected),"Different state, context, event or clock during the write history");
      const targets=t.queued[0].filter(c=>c.kind===operation);
      checkCommands(run,issued,t);
      if (!targets.length) continue;
      await run.claim(targets.map(c=>({kind:c.kind,attemptId:c.attemptId,claimGen:1})));
      const rows=checkCommands(run,issued,{queued:[]});
      for (const c of targets) {
        const call=run.calls.find(a=>a.attemptId===c.attemptId);
        check(call && call.atMs===t.input.atMs && !call.readonly && rows.find(a=>a.attemptId===c.attemptId)?.status==="Dispatched",
          "The selected operation was not handed off on its issuing step");
        writes.push({step,from:t.from,event:t.input.event?.kind??null,to:t.frame.state.tag,call});
      }
      if (seed.write && step===seed.inputs.length-1) {
        const calls=[...seed.others,...(seed.request?[seed.request]:[]),seed.write].sort((a,b)=>a.attemptId-b.attemptId);
        check(same(seed.inputs,inputs) && same(calls,[...run.calls].sort((a,b)=>a.attemptId-b.attemptId)),
          "An earlier exchange changed during the write history");
      }
    }
    return {inputs,writes,others:run.calls.filter(c=>c.kind!==operation)};
  });
}

function collision(run,records) {
  return run.writes.find((a,i)=>run.writes.slice(i+1).some(b=>
    !same(a.call.payload,b.call.payload) && records.every(k=>same(a.call.payload[k],b.call.payload[k]))));
}

export async function writeRuns(plan,p,x,job,bounds,stats,gaps) {
  const {operation}=job, distance=distances(plan,operation);
  const seeds=prefixes(x,operation,bounds), runs=[];
  if (!seeds.length) for (const init of starts([p],bounds)) {
    seeds.push({inputs:[init]});
    if (seeds.length===bounds.prefixes) break;
  }
  for (const seed of seeds) {
    if (stats.replays>=bounds.replays) { gaps.add("write replay budget"); break; }
    const trace=propose(p,seed,operation,distance,bounds,stats,gaps);
    if (!trace) continue;
    stats.replays++;
    const run=await replay(p,operation,trace,seed);
    runs.push(run);
    // If only later occurrences disagree, replay the earlier prefix
    // in a separate store as well. Equal launch values are allowed.
    const first=collision(run,job.records);
    if (first && stats.replays<bounds.replays &&
        !runs.slice(0,-1).some(r=>r.writes.some(w=>same(w.call.payload,first.call.payload)))) {
      stats.replays++;
      runs.push(await replay(p,operation,trace.slice(0,first.step+1),{}));
    }
  }
  return runs;
}

// When an abstract difference remains, try a model's launch number on
// an existing schedule. If two real prefixes varied a caller's number in
// lockstep, try that edit too. It is never a premise of either proof.
export async function tryLaunch(p,row,hints,bounds,stats,gaps) {
  if (!hints || stats.replays+2>bounds.replays) return;
  for (const a of row.runs) for (const b of row.runs) {
    if (a===b || a.writes.length<2 || stats.decisions+a.inputs.length>bounds.decisions) continue;
    const diff=change(a.inputs[0].init,b.inputs[0].init,true);
    if (!diff || diff.path[0]===p.key || !Number.isSafeInteger(diff.before) || !Number.isSafeInteger(diff.after)) continue;
    const key=Object.keys(hints).find(k=>same(path(k),diff.path));
    if (!key || hints[key]===diff.before) continue;
    const inputs=structuredClone(a.inputs);
    function set(obj,keys) {
      const last=keys.at(-1);
      for (const k of keys.slice(0,-1)) obj=obj[k];
      obj[last]=hints[key];
    }
    set(inputs[0].init,diff.path);
    for (let i=1;i<=a.writes[0].step;i++) {
      const event=inputs[i].event, other=b.inputs[i]?.event;
      if (event.timerId || event.attemptId || event.kind!==other?.kind) continue;
      const d=change(event.payload,other.payload,true);
      if (d && d.before===diff.before && d.after===diff.after) {
        set(event,["payload",...d.path]);
        break;
      }
    }
    const trace=propose(p,{inputs},row.operation,new Map(),{...bounds,suffix:0},stats,gaps);
    const calls=trace?.flatMap(t=>t.queued[0]).filter(c=>c.kind===row.operation);
    if (!calls?.some(c=>!same(c.payload,calls[0].payload))) continue;
    stats.replays+=2;
    const run=await replay(p,row.operation,trace,{});
    run.changedLaunch=key;
    const first=collision(run,row.records)??run.writes[0];
    const prefix=trace.slice(0,first.step+1);
    return [run,await replay(p,row.operation,prefix,{})];
  }
}

// After a caller queues a new read, vary one field in each of two
// replies. All four corners must admit exactly the same read schedule.
// Only a public result, view, completion or queued write counts.
import { ContractError } from "../../../runtime/src/index.ts";
import { actions,starts } from "./decision-model.mjs";
import { decision } from "./guided-replay.mjs";
import { requireThat,same } from "./load.mjs";
import { forecast,replayInfluence } from "./read-influence-run.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { distinct,examples } from "./sample-values.mjs";
import { fault } from "./source-inputs.mjs";
import { program } from "./upgrade-store.mjs";

const limits = {arguments:3,payloads:2,replay:0,elapsedMs:0,depth:5,pending:4,steps:640,
  fields:16,groups:8,variants:16,results:4};
const ordinary = name=>!/(^|::)(TimedOut|Expired|UncertainCrash)$/.test(name);
const usable = c=>c.readonly && c.timeoutMs>0 && c.safeUntilMs==null;
const id = c=>c.attemptId;
const route = c=>[c.kind,id(c)];
const reply = (c,tag,payload)=>({atMs:0,event:{kind:c.kind+"::"+tag,attemptId:id(c),claimGen:1,
  ...(payload===undefined ? {} : {payload})}});
const known = e=>fault(e) || e instanceof ContractError;

function oneField(a,b,path=[]) {
  if (same(a,b) || typeof a!==typeof b) return;
  if (typeof a!=="object") return {path,values:[a,b]};
  if (!a || !b || Array.isArray(a) || Array.isArray(b) || !same(Object.keys(a),Object.keys(b))) return;
  const changed = Object.keys(a).filter(k=>!same(a[k],b[k]));
  if (changed.length===1 && changed[0]!=="tag") return oneField(a[changed[0]],b[changed[0]],[...path,changed[0]]);
}

function answers(p,c,context,kind) {
  const replies = p.layout.operations[c.kind].replies, choices = [];
  for (const [tag,shape] of Object.entries(replies)) {
    if (!ordinary(tag) || (kind && kind!==c.kind+"::"+tag)) continue;
    const name = c.kind+"::"+tag;
    const hints = p.replies.filter(e=>e.kind===name).map(e=>e.payload);
    const bodies = examples(p,shape,limits.fields,[...hints,c.payload,context]);
    for (let i=0;i<bodies.length;i++) for (const b of bodies.slice(i+1)) {
      const a = bodies[i], field = oneField(a,b);
      if (!field) continue;
      const [x,y] = field.values;
      const cost = typeof x==="number" ? Math.min(20,Math.abs(x)+Math.abs(y)) : typeof x==="boolean" ? 0 : 8;
      choices.push({kind:c.kind+"::"+tag,attemptId:id(c),...field,cost,options:[reply(c,tag,a),reply(c,tag,b)]});
    }
  }
  return choices.sort((a,b)=>a.cost-b.cost).slice(0,limits.fields);
}

function defaultReply(p,c,context) {
  for (const [tag,shape] of Object.entries(p.layout.operations[c.kind].replies)) if (ordinary(tag)) {
    const bodies = examples(p,shape,1,[c.payload,context]);
    if (bodies.length) return reply(c,tag,bodies[0]);
  }
}

// Route names include the lane. Concurrent duplicates on one route do
// not identify which earlier request, if any, the caller meant to redo.
function* changes(path,issued,before,after) {
  const kept = before.pending.filter(c=>after.pending.some(d=>id(c)===id(d)));
  const cancelled = before.pending.filter(c=>!kept.includes(c));
  for (const fresh of after.pending.filter(c=>id(c)>=before.next)) {
    const earlier = issued.filter(c=>c.kind===fresh.kind);
    if (earlier.length!==1 || after.pending.filter(c=>c.kind===fresh.kind).length!==1) continue;
    const [old] = earlier, settled = path.findIndex(x=>x.event?.attemptId===id(old));
    const common = {path,before,after,fresh,kept,cancelled,reissued:id(fresh)};
    if (settled>=0 && path[settled].event.payload!==undefined) {
      yield {...common,old,role:"settled",settled};
      // A new batch can reach its decision with the replacement still
      // outstanding. Hold it and answer a different new lane instead.
      for (const other of after.pending) if (other.kind!==fresh.kind && id(other)>=before.next)
        yield {...common,old,role:"settled",settled,fresh:other};
    }
    if (cancelled.some(c=>id(c)===id(old))) {
      yield {...common,old,role:"cancelled"};
      for (const sibling of kept) yield {...common,old:sibling,role:"retained"};
    }
  }
}

function* inputs(p,frame,path) {
  if (!frame) {
    yield* p.launches;
    yield* starts([p],limits);
    return;
  }
  const names = new Set();
  for (const input of actions([p],[frame],limits,new Set())) {
    const {event} = input;
    if (event.timerId || (event.attemptId && !ordinary(event.kind))) continue;
    if (!event.attemptId && !names.has(event.kind) && event.payload!==undefined) {
      names.add(event.kind);
      const [payload] = examples(p,p.layout.events[event.kind],1,[path[0].init,frame.state.value,frame.context]);
      if (payload!==undefined && !same(payload,event.payload)) yield {...input,event:{...event,payload}};
    }
    yield input;
  }
}

function discover(p,stats,gaps) {
  const queue = [{path:[],issued:[]}], seen = new Set(), groups = new Map();
  outer: for (const {frame,path,issued} of queue) {
    for (const seed of inputs(p,frame,path)) {
      const event = seed.event;
      if (stats.steps>=limits.steps) { gaps.add("prefix bound"); break outer; }
      stats.steps++;
      const caller = event && !event.attemptId;
      const input = caller ? {...seed,event:{...event,eventId:"caller-"+path.length}} : seed;
      let step;
      try { step = decision(p,frame,input); }
      catch (e) { if (!known(e)) throw e; gaps.add(e.name); continue; }
      const after = step.frame;
      if (!after || after.deferred.length || step.steps.length!==1 || step.steps[0].ignored ||
          p.machine.terminalTags.has(after.state.tag) || after.pending.length>limits.pending ||
          !after.pending.every(usable) || after.timers.some(t=>t.due<=0)) continue;
      const next = [...path,input];
      if (caller && after.next>frame.next) for (const s of changes(next,issued,frame,after)) {
        const key = [frame.state.tag,event.kind,s.old.kind,s.fresh.kind,s.role,s.path[s.settled]?.event.kind].join("/");
        if (!groups.has(key)) groups.set(key,s);
      }
      const key = JSON.stringify([after,next.filter(x=>x.event?.attemptId).map(x=>x.event.kind)]);
      if (next.length>=limits.depth) gaps.add("prefix depth");
      else if (!seen.has(key)) {
        seen.add(key);
        queue.push({frame:after,path:next,issued:[...issued,...step.queued.flat()]});
      }
    }
  }
  const seeds = [...groups.values()].sort((a,b)=>Number(a.role==="cancelled")-Number(b.role==="cancelled"));
  if (seeds.length>limits.groups) gaps.add("group bound");
  return seeds.slice(0,limits.groups);
}

const corners = [[0,0],[0,1],[1,0],[1,1]];
const differs = (cells,pairs)=>pairs.some(([a,b])=>!same(cells[a].output,cells[b].output));

function* trials(p,s) {
  const {path,before,role,settled,old,fresh,cancelled} = s;
  const past = answers(p,old,before.context,path[settled]?.event.kind);
  const current = answers(p,fresh,before.context);
  const late = cancelled.map(c=>defaultReply(p,c,before.context));
  if (late.some(r=>!r)) return;
  const pairs = past.flatMap(a=>current.map(b=>[a,b]));
  const cost = ([a,b])=>a.cost+b.cost+(same(a.path,b.path) ? 0 : 1);
  for (const [a,b] of pairs.sort((a,b)=>cost(a)-cost(b))) {
    for (const reverse of role==="retained" ? [false,true] : [false]) {
      const scripts = corners.map(([i,j])=>{
        const earlier = a.options[i], latest = b.options[j];
        const inputs = role==="settled" ? path.with(settled,earlier) : [...path];
        for (const r of late) inputs.push({...((role==="cancelled" && r.event.attemptId===id(old)) ? earlier : r),retired:true});
        const order = role==="retained" ? [earlier,latest] : [latest];
        return inputs.concat(reverse ? order.reverse() : order);
      });
      yield {a,b,scripts};
    }
  }
}

function best(p,s,stats,gaps) {
  let winner, tried = 0;
  function consider(a,b,cells) {
    if (!cells.every(Boolean)) { gaps.add("incomplete combination"); return; }
    for (const c of cells) {
      const prior = c.steps[s.path.length-2].frame, next = c.steps[s.path.length-1].frame;
      if (prior.state.tag!==s.before.state.tag || !same(prior.pending,s.before.pending) ||
          !same(next.pending.map(route),s.after.pending.map(route)) || !same(c.schedule,cells[0].schedule)) {
        gaps.add("different read schedules");
        return;
      }
    }
    const earlier = differs(cells,[[0,2],[1,3]]), fresh = differs(cells,[[0,1],[2,3]]);
    const score = 2*Number(earlier)+Number(fresh);
    if (!score && cells.every(c=>!c.output.done && !c.output.writes.length && !Object.keys(c.output.views).length)) return;
    if (!winner || score>winner.score) winner = {a,b,cells,earlier,fresh,score};
  }
  for (const {a,b,scripts} of trials(p,s)) {
    if (tried++>=limits.variants) { gaps.add("payload bound"); break; }
    stats.trials++;
    try {
      const cells = scripts.map(inputs=>forecast(p,inputs));
      consider(a,b,cells);
      if (winner?.score===(s.role==="cancelled" ? 1 : 3)) break;
      if (!cells.every(c=>c && !c.output.done && !c.output.writes.length)) continue;
      // A call may only save a value. Try the next real alarm or caller
      // with the very same body and release time in all four stores.
      const frame = cells[0].frame;
      const next = actions([p],[frame],{...limits,elapsedMs:86400000},new Set());
      const kinds = new Set();
      for (const input of next) {
        const {event} = input;
        if (event.attemptId || kinds.has(event.kind) || kinds.size>=4) continue;
        kinds.add(event.kind);
        if (!event.timerId) event.eventId="after";
        consider(a,b,scripts.map(xs=>forecast(p,[...xs,input])));
      }
    } catch (e) { if (!known(e)) throw e; gaps.add(e.name); }
  }
  return winner;
}

export async function readInfluence(compiler,file,digest,traces=[]) {
  const stats = {steps:0,trials:0,runs:0}, gaps = new Set(), rows = [];
  try {
    const p = await program(compiler,file);
    requireThat(!digest || digest===p.info.digest,"Program changed before read replay");
    if (p.machine.local || !p.machine.inputs.events.size ||
        !Object.values(p.layout.operations).some(o=>o.mode==="read" && Object.values(o.replies).some(Boolean))) return;
    // Reuse typed inputs only. No prior state, timer or proof can take
    // the place of any of these four histories.
    p.launches = distinct(traces.map(t=>t[0]).filter(x=>x?.init && x.atMs===0)
      .map(x=>({atMs:0,init:x.init}))).slice(0,limits.arguments);
    p.replies = traces.flat().map(x=>x.event).filter(e=>e?.attemptId && e.payload!==undefined);
    const groups = discover(p,stats,gaps);
    if (!groups.length) return;
    const candidates = groups.map(seed=>({seed,trial:best(p,seed,stats,gaps)})).filter(x=>x.trial)
      .sort((a,b)=>b.trial.score-a.trial.score);
    if (candidates.length>limits.results) gaps.add("result bound");
    const plain = await program(compiler,file,p);
    for (const {seed,trial} of candidates.slice(0,limits.results)) {
      const {role,path,before,kept,cancelled} = seed;
      const {a,b,cells,earlier,fresh} = trial;
      const samples = [];
      try {
        for (const c of cells) {
          stats.runs++;
          samples.push(await replayInfluence(plain,c));
        }
      } catch (e) { if (!known(e)) throw e; gaps.add(e.name); continue; }
      const field = ({kind,attemptId,path,values})=>({kind,attemptId,path,values});
      rows.push({state:before.state.tag,caller:path.at(-1).event,role,reissued:seed.reissued,kept:kept.map(id),cancelled:cancelled.map(id),
        earlier:field(a),fresh:field(b),reads:cells[0].schedule.reads,changed:{earlier,fresh},samples});
    }
    return {status:rows.length ? "sampled" : "skipped",digest:p.info.digest,stats,limits,gaps:[...gaps],rows,
      scope:"Four fresh SQLite stores per row. Vary earlier and fresh reply fields independently in order 00, 01, 10, 11. Compare final views, completion, visible result and queued writes at equal read schedules.",
      limitsOfEvidence:"Ordinary replies at handoff, one worker, no deferred or local work. Matching samples cannot establish independence. No recipient behavior or intent inferred."};
  } catch (e) {
    return {status:e instanceof RequestMismatch ? "disagreement" : "unverified",error:e.message,stats};
  }
}

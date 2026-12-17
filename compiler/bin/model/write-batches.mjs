// One concrete start. Keep command order and every field except the
// allocator's fresh number. A slot is a position in the current queue,
// never an attempt ID or an identity inferred from an argument.
import { sameValue } from "../../../runtime/src/index.ts";
import { starts } from "./decision-model.mjs";
import { CoverageError } from "./decision-coverage.mjs";
import { inductionPlan } from "./induction.mjs";
import { compile, methodOf, requireThat, same } from "./load.mjs";
import { Unsupported } from "./recover-local.mjs";
import { program } from "./upgrade-store.mjs";
import { confirmBatch } from "./write-batch-replay.mjs";

const bounds = { arguments:6, pending:4, states:96, edges:768, bytes:1<<20, replay:12 };
const ordinary = tag => !["TimedOut","UncertainCrash"].includes(tag);
function need(ok,reason) { if (!ok) throw new Unsupported(reason); }

// The absence check covers every lowered handler, including branches
// never taken by the chosen start. No clock, fresh ID, keyed receipt,
// targeted cancellation or external input may distinguish two images.
function fragment(p,plan) {
  const {machine:m,layout} = p, operations = Object.keys(layout.operations);
  need(!m.local && !m.keyedReplies?.size && !m.protocol.guarded && !layout.rules?.length,
    "A local peer, keyed reply or executable rule needs its own evidence");
  need(!m.inputs.events.size && !m.inputs.timers.size && !plan.callers.length && !plan.timers.length &&
    Object.values(m.source.states).every(s=>!s.defer.length),"Caller, timer or deferred input");
  const [operation] = operations, op = layout.operations[operation];
  need(operations.length===1 && op.mode==="write" && operation===methodOf(operation),
    "Expected one remote write route");
  const tags = Object.keys(op.replies);
  need(tags.every(t=>op.replies[t]===null) && !tags.includes("Expired"),
    "Expected unit answers without a dispatch cutoff");
  requireThat(tags.includes("TimedOut") && tags.includes("UncertainCrash") &&
    same(new Set(tags.map(t=>operation+"::"+t)),m.inputs.replies),"Incomplete write replies");
  const expected = [[null,null]];
  for (const [tag,s] of Object.entries(m.source.states)) {
    for (const key of Object.keys(s.on)) expected.push([tag,key]);
  }
  requireThat(expected.length===plan.handlers.length && expected.every(([tag,key])=>
    plan.handlers.some(h=>h.from===tag && h.event===key)),"Incomplete decision coverage");
  for (const h of plan.handlers) {
    const a = h.ambient;
    need(a && a.clock===null && a.bind===null && a.cancel===null,
      "A decision can read time, bind an attempt or cancel by ID");
    need(h.routes.every(r=>r.sends.length<=(r.entered ? bounds.pending : 1) &&
      r.sends.every(s=>s.kind==="write" && s.operation===operation && !("safeUntil" in s))),
      "Only a bounded entry batch or one replacement per stay is supported");
  }
  return {operation,tags};
}

// Unit replies expose just a tag to the Gamma handler. Fail if the
// ordinary generated code reads the delivery metadata or crash payload.
function turn(m,context,init,current,slot,reply) {
  const protocol = m.protocol, previous = current?.pending ?? [];
  const start = previous.length + 1;
  let fresh = start;
  const allocate = () => fresh++;
  let step;
  if (current) {
    const c = previous[slot];
    protocol.reply(c.kind,{tag:reply});
    protocol.exchange(c.kind,c.payload,context,{tag:reply});
    const event = {kind:c.kind+"::"+reply};
    protocol.event(event);
    const read = () => { throw Error("Generated handler inspected a delivery field"); };
    for (const k of ["attemptId","claimGen","payload"]) Object.defineProperty(event,k,{get:read});
    step = m.step(current.state,event,allocate,0,context);
  } else step = m.init(init,allocate,0,context);
  protocol.decision(m.version,step,context);
  requireThat(!step.deferred && !step.timers.length && !step.emits.length && !step.transfers?.length &&
    !step.cancelledAttempts.length && fresh===start+step.outboxCmds.length,
    "Unexpected effect or allocation");
  const sent = step.outboxCmds.map(({attemptId,...body},i)=>{
    requireThat(attemptId===start+i && body.readonly===false && body.safeUntilMs==null,"Unexpected command");
    return body;
  });
  const pending = [...(step.entered ? [] : previous.filter((_,i)=>i!==slot)),...sent];
  const state = step.nextState, done = m.terminalTags.has(state.tag);
  requireThat(pending.length<=bounds.pending && (!done || !pending.length),"Unexpected queue size");
  return {state,done,pending,entered:step.entered};
}

function launch(p) {
  let fallback;
  for (const {init} of starts([p],bounds)) {
    p.machine.protocol.arguments(init);
    const context = p.machine.extractContext(init);
    p.machine.protocol.context(context);
    const initial = turn(p.machine,context,init);
    if (initial.pending.length<2) continue;
    const bodies = [];
    for (const c of initial.pending)
      if (!bodies.some(b=>sameValue(b,c.payload))) bodies.push(c.payload);
    const sample = {init,context,initial,bodies};
    if (bodies.length>1) return sample;
    fallback ??= sample;
  }
  need(fallback,"No sampled launch with overlapping writes");
  return fallback;
}

function explore(machine,{context,initial,bodies},tags) {
  const nodes = [], seen = new Map();
  let bytes = 0, edges = 0;
  function intern({state,pending,done},answered) {
    const image = {state,pending,done,answered};
    const key = JSON.stringify(image);
    requireThat(same(JSON.parse(key),image),"Image changed on the wire");
    if (seen.has(key)) return seen.get(key);
    requireThat(nodes.length<bounds.states && (bytes+=Buffer.byteLength(key))<=bounds.bytes,
      "Batch state budget reached");
    seen.set(key,nodes.length);
    return nodes.push({...image,steps:[]})-1;
  }
  intern(initial,[]);
  for (const current of nodes) for (const [slot,c] of current.pending.entries()) for (const reply of tags) {
    requireThat(++edges<=bounds.edges,"Batch edge budget reached");
    const next = turn(machine,context,null,current,slot,reply);
    // Record distinct launch bodies, including a later request with the
    // same body. This is neither a count of effects nor a success test.
    const index = bodies.findIndex(b=>sameValue(b,c.payload));
    const answered = ordinary(reply) && index>=0 && !current.answered.includes(index)
      ? [...current.answered,index].sort() : current.answered;
    current.steps.push({slot,reply,entered:next.entered,to:intern(next,answered)});
  }
  return {nodes,edges};
}

// Change only which launch claim answers first. Entry must retire the
// siblings. Match all subsequent ordinary answers by position and tag.
// Look for all initial bodies answered on one side and fewer on the other.
function contrast({nodes,bodies}) {
  if (bodies.length<2) return;
  const queue = [], seen = new Set();
  function push(left,right,a,b) {
    const key = a.to+","+b.to;
    if (!seen.has(key)) {
      seen.add(key);
      queue.push([[...left,a],[...right,b]]);
    }
  }
  for (const a of nodes[0].steps) for (const b of nodes[0].steps) {
    if (a.slot<b.slot && a.entered && b.entered && a.reply===b.reply && ordinary(a.reply)) push([],[],a,b);
  }
  for (const [left,right] of queue) {
    const [x,y] = [left,right].map(path=>nodes[path.at(-1).to]);
    requireThat(same(x.state,y.state) && same(x.pending,y.pending),"A unit answer distinguished two claims");
    if (same(x.answered,y.answered)) continue;
    if (x.done && Math.max(x.answered.length,y.answered.length)===bodies.length)
      return x.answered.length===bodies.length ? [left,right] : [right,left];
    if (left.length>=bounds.replay) continue;
    for (const a of x.steps) if (ordinary(a.reply))
      push(left,right,a,y.steps.find(b=>b.slot===a.slot && b.reply===a.reply));
  }
}

export async function writeBatches(compiler,file,digest) {
  const result = {bounds,
    scope:"One displayed launch. All finite sequences of unit reply decisions on any live slot, including hypothetical timeouts and crash tags. " +
      "Assume fresh IDs, successful steps and pure generated code. Zero-based answered indexes refer to distinct launch bodies. " +
      "A matching ordinary reply counts at settlement, even on a later attempt or an ignored reply.",
    limits:"No guarantee about other starts, timing, fairness, storage, actual crashes, recipient effects or which body a close should cover. This separate check leaves E0804 and the review verdict unchanged."};
  try {
    const p = await program(compiler,file);
    requireThat(digest && p.info.digest===digest,"Missing or changed program digest");
    const plan = inductionPlan(compiler,file,digest);
    const {operation,tags} = fragment(p,plan);
    const built = await compile(compiler,file,undefined,{observeReleases:true});
    const entry = Object.keys(built.bindings).find(k=>k.endsWith("Machine") && built.bindings[k]?.name===p.machine.name);
    const plain = built.bindings[entry], observed = built.observed[entry], closes = built.observed.$releases;
    requireThat(built.digest===digest && plain && observed && Array.isArray(closes),"Changed batch build");
    const views = built.bindings[entry.slice(0,-"Machine".length)+"Views"] ?? {};
    const sample = launch({...p,machine:plain});
    const graph = explore(plain,sample,tags);
    const {init,bodies} = sample;
    const data = {digest,operation,tags,init,bodies,...graph};
    const pair = contrast(data);
    if (pair) result.pair = await confirmBatch({plain,observed,views,closes},data,pair);
    return {...result,status:"explored",...data};
  } catch (e) {
    return {...result,status:e instanceof Unsupported ? "unsupported" : e instanceof CoverageError ? "disagreement" : "open",reason:e.message.slice(0,200)};
  }
}

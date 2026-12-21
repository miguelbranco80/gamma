// Control only. Plan::walk in refine/scalar/induction.rs visits both exits
// of every branch and all case arms. Never prune a route by its predicate,
// by its projected values, or by the path taken on the sampled start.
import { decisions } from "../core/graph.mjs";
import { batchHandles } from "./batch-handles.mjs";
import { batchOrigins } from "./batch-origins.mjs";
import { CoverageError } from "./decision-coverage.mjs";
import { inductionPlan } from "./induction.mjs";
import { keys, methodOf, requireThat, same } from "./load.mjs";
import { Unsupported } from "./recover-local.mjs";
import { program } from "./upgrade-store.mjs";

function need(ok,reason) { if (!ok) throw new Unsupported(reason); }
const maxPending = 4;

function controls({machine:m,layout},plan) {
  need(!m.local && !m.keyedReplies?.size && !m.protocol.guarded && !layout.rules?.length,
    "A local peer, keyed reply or executable rule needs its own evidence");
  need(!m.inputs.events.size && !m.inputs.timers.size && !plan.callers.length && !plan.timers.length &&
    Object.values(m.source.states).every(s=>!s.timer && !s.defer.length),"Caller, timer or deferred input");
  const operations = Object.keys(layout.operations), [operation] = operations, op = layout.operations[operation];
  need(operations.length===1 && op.mode==="write" && operation===methodOf(operation),"Expected one remote write");
  const tags = Object.keys(op.replies), events = tags.map(t=>operation+"::"+t);
  need(tags.every(t=>op.replies[t]===null) && !tags.includes("Expired"),"Expected unit replies without a cutoff");
  requireThat(tags.includes("TimedOut") && tags.includes("UncertainCrash") &&
    same(new Set(events),m.inputs.replies),"Reply alphabet changed");
  const states = layout.states[m.version];
  requireThat(same(plan.states.map(s=>s.tag).sort(),Object.keys(states).sort()) &&
    same(new Set(plan.states.filter(s=>s.terminal).map(s=>s.tag)),m.terminalTags) &&
    plan.states.every(s=>typeof s.terminal==="boolean") &&
    same(plan.states.filter(s=>!s.terminal).map(s=>s.tag).sort(),Object.keys(m.source.states).sort()),
    "Incomplete state or terminal coverage");
  need(plan.gaps.every(g=>/^(Either test result|Unknown match arm|Either borrow arm) at L\d+$/.test(g)),
    "Unknown source projection gap");

  const {nodes} = decisions(plan);
  const unseen = new Set(nodes);
  function decision(from,event,line) {
    const node = nodes.find(({h})=>h.from===from && h.event===event);
    requireThat(node && unseen.delete(node) && node.h.line===line && node.edges.length,
      "Missing decision at L"+line);
    const {h,edges} = node;
    // The scalar solver may have to admit both outcomes. This graph
    // already counts every exit, including both sides of such a test.
    const marker=h.openGuard===true?["openGuard"]:[];
    keys(h,["from","event","line","domain","valid","admission","shape","slots","vars","routes","sites","names","ambient",...marker],"Decision");
    // Arithmetic names label existing terms only. Do not interpret
    // their spelling as a condition, data source or queue operation.
    requireThat(h.names && typeof h.names==="object" && !Array.isArray(h.names) &&
      Object.keys(h.names).length<=128 && Object.entries(h.names).every(([key,name])=>
        /^t\d+$/.test(key) && typeof name==="string" && /^[a-zA-Z_]\w{0,39}$/.test(name)),
      "Malformed calculation names at L"+line);
    need(same(h.ambient,{clock:null,bind:null,cancel:null}),"Clock, bound attempt or cancellation at L"+line);
    let choice;
    for (const {r} of edges) {
      const display = plan.replySchema.views.length ? ["views"] : [];
      keys(r,["to","entered","line","when","updates","sends","localReplies","evaluations",...display],"Commit");
      requireThat(typeof r.to==="string" && Object.hasOwn(states,r.to) &&
        typeof r.entered==="boolean" && (r.entered || r.to===from),
        "Unknown entry or stay at L"+r.line);
      need(same(r.localReplies,[]) && Array.isArray(r.sends) && r.sends.length<=(r.entered ? maxPending : 1),
        "Oversized batch or local reply at L"+r.line);
      for (const s of r.sends) {
        // Plan::steps records both borrow arms on ONE route. Such a send
        // need not execute even when the enclosing route commits.
        need(s.when==="true" && s.operation===operation && s.kind==="write" && !("safeUntil" in s),
          "Conditional or unsupported request at L"+s.line);
        keys(s,["operation","kind","line","when","fields","shape","slots","timeout"],"Write");
      }
      const next = {to:r.to,entered:r.entered,sends:r.sends.length};
      need(!choice || same(choice,next),"Different control outcomes at L"+line);
      choice = next;
    }
    return {line,routes:edges.length,...choice};
  }
  const initial = decision(null,null,m.source.init), handlers = [];
  need(initial.entered && initial.sends>=2,"Expected an overlapping launch");
  for (const [from,s] of Object.entries(m.source.states)) {
    const ignore = s.ignoreReplies ?? [];
    requireThat(Object.keys(s.on).every(e=>events.includes(e)) &&
      ignore.every(e=>events.includes(e) && !Object.hasOwn(s.on,e)),"Unknown or conflicting reply handler");
    for (const [i,reply] of tags.entries()) {
      const e = events[i];
      // codegen_ts::silent_cases includes all other scoped replies.
      handlers.push(Object.hasOwn(s.on,e) ?
        {from,reply,kind:"on",...decision(from,e,s.on[e])} :
        {from,reply,kind:ignore.includes(e)?"ignore":"implicit",to:from,entered:false,sends:0});
    }
  }
  requireThat(!unseen.size,"Extra projected handler");
  return {operation,tags,initial,handlers};
}

// Induction on committed decisions. Entry retires all siblings, stay
// removes only the answering slot. New attempts append in issue order.
// A stay replaces at most one, so the finite queue bound is inductive.
function graph(m,{initial,handlers}) {
  const nodes = [];
  let edges = 0;
  function intern(tag,pending) {
    const old = nodes.findIndex(n=>n.tag===tag && n.pending===pending);
    if (old>=0) return old;
    const done = m.terminalTags.has(tag);
    requireThat(nodes.length<96 && pending<=maxPending && (!done || !pending),"Invalid or oversized control graph");
    return nodes.push({tag,pending,done,steps:[]})-1;
  }
  intern(initial.to,initial.sends);
  for (const n of nodes) {
    const slots = Array.from({length:n.pending},(_,i)=>i);
    for (const slot of slots) for (const h of handlers) if (h.from===n.tag) {
      requireThat(++edges<=768,"Control graph edge budget reached");
      const {reply,entered,sends} = h, keep = entered ? [] : slots.filter(i=>i!==slot);
      n.steps.push({slot,reply,entered,keep,sends,to:intern(h.to,keep.length+sends)});
    }
  }
  return {nodes,edges,idle:nodes.flatMap((n,i)=>!n.done && !n.pending ? [i] : [])};
}

// Check both directions of the projection at every reachable concrete
// image. Replay each edge, including the launch, to check the actual
// survivor order and the freshly appended commands for this sample.
function audit(m,batch,{operation,tags,initial,nodes}) {
  requireThat(batch.operation===operation && same(batch.tags,tags),"Different operation or replies");
  m.protocol.arguments(batch.init);
  const context = m.extractContext(batch.init);
  m.protocol.context(context);
  const projection = batch.nodes.map(n=>nodes.findIndex(a=>
    a.tag===n.state.tag && a.pending===n.pending.length && a.done===n.done));
  requireThat(projection[0]===0 && !projection.includes(-1) && new Set(projection).size===nodes.length,
    "Different initial, terminal or queue coverage");
  function check({entered,keep,sends,slot,reply},to,source) {
    const start = (source?.pending.length ?? 0)+1;
    let fresh = start;
    const allocate = ()=>fresh++;
    if (source) {
      const c = source.pending[slot];
      m.protocol.reply(c.kind,{tag:reply});
      m.protocol.exchange(c.kind,c.payload,context,{tag:reply});
      m.protocol.event({kind:c.kind+"::"+reply});
    }
    const d = source ? m.step(source.state,{kind:operation+"::"+reply},allocate,0,context)
      : m.init(batch.init,allocate,0,context);
    m.protocol.decision(m.version,d,context);
    requireThat(d.entered===entered && !d.deferred && !d.timers.length && !d.emits.length &&
      !d.transfers?.length && !d.cancelledAttempts.length && fresh===start+sends && d.outboxCmds.length===sends,
      "Different commit or effects");
    const sent = d.outboxCmds.map(({attemptId,...cmd},i)=>{
      requireThat(attemptId===start+i && cmd.kind===operation && cmd.readonly===false && cmd.safeUntilMs==null,
        "Different write");
      return cmd;
    });
    const pending = [...keep.map(i=>source.pending[i]),...sent], target = batch.nodes[to];
    requireThat(same(target.state,d.nextState) && same(target.pending,pending),"Different saved state or queue");
  }
  check({...initial,keep:[]},0);
  const reached = new Set([0]);
  let edges = 0;
  for (const id of reached) {
    const n = batch.nodes[id], choices = nodes[projection[id]].steps;
    requireThat(n.steps.length===choices.length,"Different action count");
    for (const a of choices) {
      const e = n.steps.find(e=>e.slot===a.slot && e.reply===a.reply);
      requireThat(e && a.entered===e.entered && Number.isInteger(e.to) && projection[e.to]===a.to,
        "Missing or different slot/reply action");
      check(a,e.to,n);
      reached.add(e.to);
      edges++;
    }
  }
  requireThat(reached.size===batch.nodes.length && edges===batch.edges,"Disconnected or incomplete concrete graph");
  return {projection,edges};
}

export async function batchControl(compiler,file,batch) {
  let status = "open";
  try {
    const p = await program(compiler,file), {digest} = p.info;
    const plan = inductionPlan(compiler,file,digest);
    const table = controls(p,plan);
    requireThat(batch?.status==="explored",batch?.reason ?? "Expected a complete write batch graph");
    requireThat(batch.digest===digest,"Missing or changed batch digest");
    const result = {...table,...graph(p.machine,table)};
    status = "disagreement";
    const concrete = audit(p.machine,batch,result);
    const maxPending = Math.max(...result.nodes.map(n=>n.pending));
    const control = {status:"proved",digest,...result,maxPending,concrete,
      scope:"For every successful fresh launch and successful live-slot unit reply decision, the state tag, terminality, entry, surviving slot order and number of new writes follow this graph. Slots and node IDs start at zero.",
      assumptions:"Exhaustive checked routes, pure generated decisions, fresh attempt IDs and the standard settlement, retirement and append rules.",
      limits:"All slot and tag choices are hypothetical. No claim about feasibility, payloads, close ownership, delivery, timing, progress or storage."};
    control.origins = batchOrigins(p,plan,control,batch);
    if (control.origins.status==="disagreement") return control.origins;
    control.handles = await batchHandles(compiler,file,control,batch);
    if (control.handles.status==="disagreement") return control.handles;
    return control;
  } catch (e) {
    return {status:e instanceof Unsupported ? "unsupported" : e instanceof CoverageError ? "disagreement" : status,reason:e.message.slice(0,200)};
  }
}

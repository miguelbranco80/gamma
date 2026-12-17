// A dispatch date or a confirmed reply may expose a timed write. Replay
// serial reads, an optional final read batch and the timer in a fresh
// store. Only the live worker can claim work or advance a timer.
import { issueCutoffs } from "./issue-cutoff.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { session, Unsupported } from "./recovery.mjs";

function script(p,trace,bounds) {
  if (trace.length<3 || trace.length>bounds.depth+1 || Buffer.byteLength(JSON.stringify(trace))>32768) return;
  const start = trace[0], last = trace.at(-1), timer = last.event;
  if (!start.init || start.atMs!==0 || !timer?.timerId || !p.machine.inputs.timers.has(timer.kind) ||
      timer.payload?.at!==last.atMs || !Number.isSafeInteger(last.atMs) || last.atMs<=0) return;
  const reads = [];
  for (const {event,atMs,claimAtMs} of trace.slice(1,-1)) {
    if (atMs!==0 || claimAtMs || event?.claimGen!==1 || !Number.isSafeInteger(event.attemptId) ||
        !p.machine.inputs.replies.has(event.kind)) return;
    const [kind,tag] = event.kind.split("::");
    if (p.layout.operations[kind].mode!=="read" || ["Expired","TimedOut","UncertainCrash"].includes(tag)) return;
    reads.push({kind,attemptId:event.attemptId,reply:{tag,...(event.payload===undefined ? {} : {value:event.payload})}});
  }
  const prefix = {reads,timer:{instanceId:"sample",timerId:timer.timerId,name:timer.kind,dueAtMs:last.atMs}};
  return {args:start.init,action:{atMs:last.atMs,prefix}};
}

function* handoffs(dates,replies) {
  const batches = [];
  if (dates?.status==="analyzed") for (const {operation,relations} of dates.sends) {
    const sample = relations.find(r=>r.left==="now" && r.right==="safe_until")?.examples.before;
    if (sample?.claimedAtMs==null) continue;
    const path = {operation,id:"timer-"+sample.trace,trace:dates.traces[sample.trace],sample};
    if (path.trace.length===3) yield path;
    else batches.push(path);
  }
  // Do not displace ordinary single-answer examples at the crash limit.
  yield* batches;
  // Omit the final answer. The fresh worker proposes its own reply,
  // and must issue exactly the same request before that reply arrives.
  for (const [i,{trace,call,recovery}] of replies.entries()) {
    const last = trace.at(-1);
    if (recovery || call.readonly || call.claimGen!==1 || call.safeUntilMs==null ||
        call.atMs>=call.safeUntilMs || call.atMs!==trace.at(-2)?.atMs || last.atMs!==call.atMs ||
        last.event?.attemptId!==call.attemptId || last.event.claimGen!==1 ||
        last.event.kind.split("::")[0]!==call.kind) continue;
    const {atMs,attemptId,safeUntilMs} = call;
    yield {operation:call.kind,id:"timer-reply-"+i,trace:trace.slice(0,-1),sample:{atMs,attemptId,safeUntilMs,call}};
  }
}

// A read can queue the next one, or arm the timer for the first time.
// Use an ordinary confirmed pump for each such singleton. Leave a group
// of reads (and any unanswered siblings) to the existing timed pump.
async function prepare(run,path,action) {
  const {reads,timer} = action.prefix, prior = [];
  for (const [i,{kind,attemptId,reply}] of reads.entries()) {
    const {work,timers,buffered} = run.saved();
    if (work.length!==1 || (i===reads.length-1 && same(timers,[timer]))) break;
    const [w] = work;
    if (buffered || timers.some(t=>t.dueAtMs<=0) || !w.readonly || w.status!=="Pending" ||
        w.claimGen!==0 || w.kind!==kind || w.attemptId!==attemptId || (w.safeUntilMs!=null && w.safeUntilMs<=0))
      return;
    const step = {atMs:0,confirmed:{kind,attemptId},replies:[reply]};
    path.push(step);
    await run.apply(step);
    prior.push([kind,attemptId,1]);
  }
  return prior.length ? {...action,prefix:{prior,reads:reads.slice(prior.length),timer}} : action;
}

async function sites(p,{args,action},operation,example) {
  let index = 0, isolated = false, timed = false;
  const found = [], path = [];
  const run = session(p,{hit(cut,{kind,state,claim}) {
    index++;
    if (!timed || cut==="read-in-flight") return;
    const image = run.snapshot();
    if (cut==="before-write") isolated = image.saved.work.length===1;
    found.push({args,path,cut,kind,state,index,claim,checkpoint:hash(JSON.stringify(image))});
  }});
  try {
    run.start(args);
    const target = await prepare(run,path,action);
    if (!target) return;
    path.push(target);
    timed = true;
    const variants = await run.apply(target);
    const [before,after,end] = found;
    if (found.length!==3 || !isolated || before.cut!=="before-write" || after.cut!=="after-write" ||
        end.cut!=="pump-committed" || end.kind!==action.prefix.timer.name || before.kind!==operation) return;
    const {attemptId,safeUntilMs,claimGen} = before.claim;
    requireThat(claimGen===1 && attemptId===example.attemptId && safeUntilMs===example.safeUntilMs &&
      action.atMs===example.atMs && same(before.claim,after.claim) &&
      (example.call ? same({...before.claim,atMs:action.atMs},example.call) : action.atMs===example.claimedAtMs),
      "Timed handoff disagreed with the confirmed dispatch");
    const send = run.trace.find(t=>t.send===operation && t.attemptId===attemptId);
    if (send.reply.tag==="TimedOut") return; // the sampled response is immediate
    requireThat(action.during || run.trace.some(t=>t.event===operation+"::"+send.reply.tag &&
      t.replyTo?.attemptId===attemptId && t.replyTo.claimGen===claimGen),
      "Missing timed reply settlement");
    return {before,after,end,variants,reply:send.reply};
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
  } finally {run.close();}
}

// Try the same answer tag with just one different field. Ordinary
// generation and protocol checks still own both adapter responses.
function changed(first,other) {
  if (!first.value || typeof first.value!=="object" || first.tag!==other.tag ||
      !other.value || !same(Object.keys(first.value),Object.keys(other.value))) return;
  const keys = Object.keys(first.value).filter(k=>!same(first.value[k],other.value[k]));
  if (keys.length===1) return keys[0];
}

export async function timedCrashes(compiler,file,p,cases,bounds,gaps,missing,audit,replies) {
  if (cases.length>=bounds.crashes || bounds.depth<2 || !p.machine.inputs.timers.size ||
      ![...missing].some(k=>p.layout.operations[k].mode==="write")) return;
  const dates = await issueCutoffs(compiler,file,p.digest);
  requireThat(dates?.status!=="disagreement","Dispatch date example disagreed with execution during crash discovery");
  if (dates?.status==="analyzed") requireThat(dates.program.digest===p.digest,"Source changed during timed crash discovery");
  for (const {operation,id,trace,sample} of handoffs(dates,replies)) {
    if (!missing.has(operation) || p.layout.operations[operation].mode!=="write" ||
        cases.length>=bounds.crashes) continue;
    const proposal = script(p,trace,bounds);
    if (!proposal) continue;
    audit.tried++;
    const base = await sites(p,proposal,operation,sample);
    if (!base) continue;
    audit.matched++;
    missing.delete(operation);
    audit.starts.push({id,args:structuredClone(proposal.args)});
    const results = [];
    const serialReads = base.before.path.length-1;
    (audit.timed ??= []).push({id,operation,atMs:sample.atMs,safeUntilMs:sample.safeUntilMs,
      ...(serialReads && {serialReads}),results});
    function add(site,info) {
      if (cases.length===bounds.crashes) {gaps.add("Additional crash points beyond the limit"); return;}
      cases.push({...site,fromReply:id});
      const caseIndex = cases.length-1;
      audit.added.push({caseIndex,operation:site.kind,cut:site.cut});
      if (info) results.push({caseIndex,...info});
    }
    add(base.before);
    add(base.after);
    add(base.end,{});
    const alternatives = [];
    const other = base.variants.find(a=>changed(base.reply,a.replies[0]));
    if (other) alternatives.push({edit:{replies:other.replies},info:{changed:changed(base.reply,other.replies[0])}});
    const caller = [...p.machine.inputs.events].find(k=>p.layout.events[k]===null);
    if (caller && bounds.depth>=proposal.action.prefix.reads.length+2)
      alternatives.push({edit:{during:{kind:caller,eventId:"input-0"}},info:{caller}});
    for (const {edit,info} of alternatives) {
      if (cases.length===bounds.crashes) {gaps.add("Additional crash points beyond the limit"); break;}
      const trial = await sites(p,{...proposal,action:{...proposal.action,...edit}},operation,sample);
      requireThat(trial?.after.checkpoint===base.after.checkpoint,"Different rows before the timed write reply");
      add(trial.end,info);
    }
  }
}

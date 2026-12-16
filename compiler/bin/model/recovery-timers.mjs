// A dispatch-date example can stop at a timer that already handed off a
// write. Repeat the read, timer and real pumps on a fresh store. Kill only
// when the timer again hands off that one write with the recorded cutoff.
import { issueCutoffs } from "./issue-cutoff.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { session, Unsupported } from "./recovery.mjs";

function script(p,trace) {
  if (trace.length!==3 || Buffer.byteLength(JSON.stringify(trace))>32768) return;
  const [start,answer,last] = trace;
  const event = answer.event, timer = last.event;
  if (!start.init || start.atMs!==0 || answer.atMs!==0 || answer.claimAtMs ||
      event?.claimGen!==1 || !p.machine.inputs.replies.has(event.kind) ||
      !timer?.timerId || !p.machine.inputs.timers.has(timer.kind) || timer.payload?.at!==last.atMs) return;
  const [kind,tag] = event.kind.split("::");
  if (p.layout.operations[kind].mode!=="read" || ["Expired","TimedOut","UncertainCrash"].includes(tag)) return;
  const prefix = { confirmed:{kind,attemptId:event.attemptId},
    reply:{tag,...(event.payload===undefined ? {} : {value:event.payload})},
    timer:{instanceId:"sample",timerId:timer.timerId,name:timer.kind,dueAtMs:last.atMs} };
  return {args:start.init,action:{atMs:last.atMs,prefix}};
}

async function sites(p,{args,action},operation,example) {
  let index = 0, isolated = false;
  const found = [];
  const run = session(p,{hit(cut,{kind,state,claim}) {
    index++;
    if (cut==="created" || cut==="read-in-flight") return;
    const image = run.snapshot();
    if (cut==="before-write") isolated = image.saved.work.length===1;
    found.push({args,path:[action],cut,kind,state,index,claim,checkpoint:hash(JSON.stringify(image))});
  }});
  try {
    run.start(args);
    const variants = await run.apply(action);
    const [before,after,end] = found;
    if (found.length!==3 || !isolated || before.cut!=="before-write" || after.cut!=="after-write" ||
        end.cut!=="pump-committed" || end.kind!==action.prefix.timer.name || before.kind!==operation) return;
    const {attemptId,safeUntilMs,claimGen} = before.claim;
    requireThat(claimGen===1 && attemptId===example.attemptId && safeUntilMs===example.safeUntilMs &&
      action.atMs===example.atMs && action.atMs===example.claimedAtMs && same(before.claim,after.claim),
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

export async function timedCrashes(compiler,file,p,cases,bounds,gaps,missing,audit) {
  if (cases.length>=bounds.crashes || bounds.depth<2 || !p.machine.inputs.timers.size ||
      ![...missing].some(k=>p.layout.operations[k].mode==="write")) return;
  const dates = await issueCutoffs(compiler,file,p.digest);
  requireThat(dates?.status!=="disagreement","Dispatch date example disagreed with execution during crash discovery");
  if (dates?.status!=="analyzed") return;
  requireThat(dates.program.digest===p.digest,"Source changed during timed crash discovery");
  for (const {operation,relations} of dates.sends) {
    const sample = relations.find(r=>r.left==="now" && r.right==="safe_until")?.examples.before;
    if (!missing.has(operation) || p.layout.operations[operation].mode!=="write" ||
        sample?.claimedAtMs==null || cases.length>=bounds.crashes) continue;
    const proposal = script(p,dates.traces[sample.trace]);
    if (!proposal) continue;
    audit.tried++;
    const base = await sites(p,proposal,operation,sample);
    if (!base) continue;
    audit.matched++;
    missing.delete(operation);
    const id = "timer-"+sample.trace;
    audit.starts.push({id,args:structuredClone(proposal.args)});
    const results = [];
    (audit.timed ??= []).push({id,operation,atMs:sample.atMs,safeUntilMs:sample.safeUntilMs,results});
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
    if (caller && bounds.depth>=3)
      alternatives.push({edit:{during:{kind:caller,eventId:"input-0"}},info:{caller}});
    for (const {edit,info} of alternatives) {
      if (cases.length===bounds.crashes) {gaps.add("Additional crash points beyond the limit"); break;}
      const trial = await sites(p,{...proposal,action:{...proposal.action,...edit}},operation,sample);
      requireThat(trial?.after.checkpoint===base.after.checkpoint,"Different rows before the timed write reply");
      add(trial.end,info);
    }
  }
}

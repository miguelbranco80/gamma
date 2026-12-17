// Reuse a confirmed answer path only to propose public inputs and reply
// values. Discover the interruption points again on the real worker.
// No model state, claim, event ID or clock from another store is copied.
import { sameValue } from "../../../runtime/src/index.ts";
import { answerFields } from "./answer-replay.mjs";
import { hash, requireThat } from "./load.mjs";
import { timedCrashes } from "./recovery-timers.mjs";
import { session } from "./recovery.mjs";

const key = c=>JSON.stringify([c.cut,c.state,c.kind.split("::")[0]]);
const interrupt = c=>["before-write","after-write","read-in-flight"].includes(c.cut);

function actions(p,{trace,call},bounds) {
  if (!trace?.[0]?.init || trace[0].atMs!==0 || trace.length<2 ||
      trace.length>bounds.depth+1 || Buffer.byteLength(JSON.stringify(trace))>32768) return;
  const path = [];
  for (let i=1;i<trace.length;i++) {
    const {atMs,event,claimAtMs} = trace[i];
    if (!Number.isSafeInteger(atMs) || atMs<trace[i-1].atMs || !event ||
        claimAtMs!=null && claimAtMs!==atMs || event.timerId!==undefined) return;
    if (p.machine.inputs.events.has(event.kind)) {
      if (event.attemptId!==undefined) return;
      path.push({atMs,event:{...event,eventId:"input-"+(i-1)}});
    } else {
      const [kind,tag] = event.kind.split("::");
      if (!p.machine.inputs.replies.has(event.kind) || ["UncertainCrash","Expired"].includes(tag) ||
          event.claimGen!==1 || !Number.isSafeInteger(event.attemptId)) return;
      const reply = {tag,...(event.payload===undefined ? {} : {value:event.payload})};
      path.push({atMs,confirmed:{kind,attemptId:event.attemptId},replies:[reply]});
    }
  }
  const last = path.at(-1);
  if (call.atMs!==last.atMs || call.kind!==last.confirmed?.kind ||
      call.attemptId!==last.confirmed.attemptId || call.claimGen!==1) return;
  return {args:trace[0].init,path};
}

async function sites(p,sample,script) {
  const {args,path} = script;
  let index = 0, position = 0;
  const found = [];
  const run = session(p,{hit(cut,{kind,state,claim}) {
    index++;
    if (!position) return;
    // Serialize here, before a later reply can extend a live trace.
    const checkpoint = hash(JSON.stringify(run.snapshot()));
    found.push({args,path:path.slice(0,position),cut,kind,state,index,claim,checkpoint});
  }});
  try {
    run.start(args);
    for (const action of path) {
      position++;
      const {work,timers,buffered} = run.saved();
      if (buffered || timers.some(t=>t.dueAtMs<=action.atMs)) return;
      if (action.confirmed && (work.length!==1 || work[0].status!=="Pending" ||
          work[0].kind!==action.confirmed.kind || work[0].attemptId!==action.confirmed.attemptId ||
          work[0].safeUntilMs!=null && work[0].safeUntilMs<=action.atMs)) return;
      await run.apply(action);
    }
    const target = found.find(c=>interrupt(c) && c.path.length===path.length);
    requireThat(target && sameValue({...target.claim,atMs:path.at(-1).atMs},sample.call),
      "Reply example did not reproduce the issued request");
    return found;
  } finally {run.close();}
}

export async function extraCrashes(compiler,file,p,cases,bounds,gaps) {
  if (p.writer || cases.length>=bounds.crashes) return;
  const missing = new Set(Object.entries(p.layout.operations)
    .filter(([,op])=>["read","write"].includes(op.mode)).map(([name])=>name));
  for (const c of cases) if (interrupt(c)) missing.delete(c.kind);
  if (!missing.size) return;
  const evidence = await answerFields(compiler,file,p.digest);
  requireThat(evidence?.status!=="disagreement","Reply example disagreed with execution during crash discovery");
  const replies = evidence?.status==="analyzed" && evidence.traces;
  if (replies) requireThat(evidence.digest===p.digest,"Source changed during additional crash discovery");
  const seen = new Set(cases.map(key)), extra = [];
  const audit = {missing:[...missing],tried:0,matched:0,starts:[],added:[]};
  for (const [id,sample] of (replies || []).entries()) {
    if (!missing.has(sample.call.kind)) continue;
    audit.tried++;
    const script = actions(p,sample,bounds);
    if (!script) continue;
    const reached = await sites(p,sample,script);
    if (!reached) continue;
    audit.matched++;
    audit.starts.push({id,args:structuredClone(sample.trace[0].init)});
    for (const site of reached) {
      if (seen.has(key(site))) continue;
      seen.add(key(site));
      extra.push({...site,fromReply:id});
      if (interrupt(site)) missing.delete(site.kind);
    }
  }
  // Keep all ordinary cases. Prefer the two sides of a write over
  // auxiliary caller checks, preserving the order of each pair.
  extra.sort((a,b)=>Number(interrupt(b))-Number(interrupt(a)));
  for (const t of extra) {
    if (cases.length===bounds.crashes) {gaps.add("Additional crash points beyond the limit"); break;}
    cases.push(t);
    audit.added.push({caseIndex:cases.length-1,operation:t.kind,cut:t.cut});
  }
  await timedCrashes(compiler,file,p,cases,bounds,gaps,missing,audit,replies || []);
  if (!replies && evidence && missing.size) gaps.add("No additional confirmed reply paths for "+[...missing].join(", "));
  if (replies || audit.timed || audit.timedBatches) return audit;
}

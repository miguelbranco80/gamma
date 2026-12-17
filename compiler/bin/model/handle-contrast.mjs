// Two successful replies, one outstanding write at a time. A field
// supplying both requests can come from the handle closed second. Check
// the handoff between decisions even when the two handles look identical.
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";
import {compile,hash,requireThat,same} from "./load.mjs";
import {observe} from "./ownership-probe.mjs";
import {follow} from "./ownership-store.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const at=(state,path)=>path.reduce((v,key)=>v[key],state);
const location=({state,line,ordinal})=>({state,line,ordinal});
const match=(a,b)=>same(location(a),location(b));

// Samples from different close sites are only hints. In particular the
// first can come from a different launch, order or generation.
function proposal(e,digest) {
  const o=e?.ownership, f=o?.fieldSource, w=f?.witness;
  if (!digest || o?.digest!==digest || o.status!=="sampled" || f?.status!=="replayed" ||
      !w || w.queued!==0 || w.command?.readonly!==false || w.trace?.length!==2 || !w.trace[0].init ||
      !w.reads?.some(r=>r.different) || f.dispatch?.status==="replayed") return;
  const source=e.current?.requestSources?.releases?.find(r=>r.reply===w.reply && r.resource===w.resource);
  if (!source) return;
  const sites=o.sites.filter(s=>s.reply===w.reply && s.resource===w.resource &&
    source.sites.some(site=>match(site,s) && same(site.continuity,s.continuity)));
  const first=sites.find(s=>match(s,w));
  if (!first) return;
  for (const second of sites) {
    const x=second.sample;
    if (!x || x.queued!==1 || x.introduced || second.state!==w.nextState ||
        x.trace.length!==3 || !same(x.trace.slice(0,2),w.trace) || x.trace.some(i=>i.atMs!==0) ||
        !x.trace.slice(1).every((i,n)=>i.event?.kind===w.reply && i.event.claimGen===1 &&
          i.event.attemptId===[w,x][n].command.attemptId)) continue;
    if (x.reads?.some(r=>!r.different && w.reads.some(s=>s.different &&
        s.field===r.field && s.argument===r.argument))) return {first,second,w,x};
  }
}

function plan(p,trace) {
  const path=[];
  for (const input of trace) {
    const prev=path.at(-1);
    requireThat(!prev?.observation.done,"Reply after the terminal state");
    const step=decideEarly(p,prev?.frame,structuredClone(input));
    requireThat(step?.steps.length===1 && !step.steps[0].ignored && !step.steps[0].deferred &&
      !step.frame.timers.length && !step.frame.deferred.length && !step.observation.transfers.length,
      "Need three direct decisions without timers or local work");
    path.push(step);
  }
  const last=path.at(-1);
  if (!path.slice(0,2).every((s,i)=>s.queued[0].length===1 && same(s.queued[0],s.frame.pending) &&
      !s.frame.pending[0].readonly && s.frame.pending[0].attemptId===trace[i+1].event.attemptId) ||
      !last.observation.done || last.frame.pending.length || last.queued[0].length) return;
  return path;
}

function checkSite(pair,site,sample,history) {
  const last=history.at(-1);
  requireThat(last.closes.length===1 && match(last.closes[0],site) && sample.nextState===last.step.nextState.tag,
    "Different executed close");
  const result=follow(pair,site,history);
  requireThat(!result.introduced && result.slots.length===1 && result.queued===sample.queued &&
    same(result.command,sample.command) && same(result.handle,sample.handle) &&
    same(result.slots,sample.slots) && same(result.reads,sample.reads) && result.sendLine===sample.sendLine,
    "Changed request or handle path");
  return result;
}

function connect(pair,{first,second,w,x},history,run) {
  const a=checkSite(pair,first,w,history.slice(0,2)), b=checkSite(pair,second,x,history);
  const turn=history[1], [one,two]=run.calls;
  const claim=({instanceId,boot,atMs,...rest})=>rest;
  requireThat(same(w.handoff.state,turn.before) && same(w.handoff.trace,x.trace.slice(0,1)) &&
    w.handoff.atMs===one.atMs && same(claim(w.handoff.claim),claim(one)),"Changed initial handoff");
  for (const r of a.reads.filter(r=>r.different)) {
    if (!b.reads.some(s=>!s.different && r.field===s.field && r.argument===s.argument)) continue;
    // Both sides of this bridge are inside the first reply's decision.
    // Follow the exact original through validator copies, never a record
    // rebuilt with the same fields. SQLite round trips use verified slots.
    const original=at(turn.before,r.slot), carried=at(turn.step.nextState,b.slots[0]);
    if ((turn.copies.get(carried)??carried)!==original || original===at(turn.before,a.slots[0])) continue;
    checkEarly(same(one.payload[r.argument],original[r.field]) && same(two.payload[r.argument],original[r.field]),
      "The two adapter calls disagree with the carried field");
    return {resource:w.resource,reply:w.reply,argument:r.argument,field:r.field,from:r.slot,
      first:{...location(first),closed:a.slots[0],sendLine:a.sendLine},
      second:{...location(second),closed:b.slots[0],sendLine:b.sendLine},
      equalFields:same(a.handle,b.handle),trace:x.trace,calls:run.calls,states:run.commits.map(c=>c.state)};
  }
}

export async function handleContrast(compiler,file,digest,e) {
  const rows=[], report={digest,rows,scope:"One fresh launch and two immediate simulated replies. "+
    "The ordinary and observing SQLite runs agree on decisions, claims and committed records.",
    limits:"The field belongs to a local handle. Its meaning to a recipient and any external effects remain open."};
  try {
    const hint=proposal(e,digest);
    if (!hint) return;
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest && !p.machine.local,"Changed program or local peer");
    const path=plan(p,hint.x.trace);
    if (!path) return;
    const fresh=await enforcedProgram(compiler,file,p);
    const runtime=new URL("./ownership-probe.mjs",import.meta.url).href;
    const build=await compile(compiler,file,runtime,{observeReleases:true});
    requireThat(build.digest===digest,"Changed handle observer build");
    const name=Object.keys(build.bindings).find(k=>k.endsWith("Machine") && build.bindings[k]?.name===p.machine.name);
    const pair={plain:fresh.machine,observed:build.observed[name],closes:build.observed.$releases,
      fieldSources:build.observed.$fieldSources,layout:p.layout};
    const history=[], plain=await replayEarly(fresh,path);
    const watched=await replayEarly({...fresh,machine:observe(pair,history)},path);
    checkEarly(same(plain,watched) && history.length===3 && plain.calls.length===2 &&
      same(plain.commits.map(c=>c.input),hint.x.trace) && plain.requests.every(r=>r.status==="Settled"),
      "Different SQLite close histories or adapter calls");
    const row=connect(pair,hint,history,plain);
    if (!row) return;
    rows.push(row);
    report.status="sampled";
    return {...report,evidence:stamp(report)};
  } catch (err) {
    return {...report,status:err instanceof RequestMismatch?"disagreement":"unverified",error:err.message.slice(0,180)};
  }
}

export function checkedHandleContrasts(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="sampled" || report.evidence!==stamp(report)) return [];
  return report.rows;
}

const place=(state,slot)=>[state,...slot.slice(1)].join(".");
function describe(r,short) {
  const [one,two]=r.calls, tag=r.reply.split("::")[1], source=place(r.first.state,r.from);
  const field=source+"."+r.field, other=place(r.first.state,r.first.closed), moved=place(r.second.state,r.second.closed);
  const value=JSON.stringify(one.payload[r.argument]);
  if (short) return one.kind+"."+r.argument+" ← "+field+" twice. "+tag+" #"+one.attemptId+
    " closed "+other+". #"+two.attemptId+" closed "+source+" via "+moved+
    (r.equalFields?" · identical fields.":".");
  const data=value?.length<=60?" ("+value+")":"";
  const equal=r.equalFields?" The two handles had identical fields.":"";
  return one.kind+" · Both requests took "+r.argument+" from "+field+data+". "+tag+" #"+one.attemptId+
    " closed "+other+". "+tag+" #"+two.attemptId+" closed the original "+r.resource+" from "+source+
    " in "+moved+"."+equal;
}

export function shortHandle(report,digest,witness) {
  const [r]=checkedHandleContrasts(report,digest);
  if (!r) return;
  if (witness && (!match(r.first,witness) || witness.reply!==r.reply ||
      !same(r.trace.slice(0,2),witness.trace) || !same(witness.slots,[r.first.closed]) ||
      !witness.reads.some(x=>x.different && same(x.slot,r.from) && x.field===r.field &&
        x.argument===r.argument))) return;
  return describe(r,true);
}

export function handleContrastLines(report,digest) {
  return checkedHandleContrasts(report,digest).map(r=>describe(r,false));
}

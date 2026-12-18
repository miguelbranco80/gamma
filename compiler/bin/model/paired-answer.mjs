// A replay found a public difference. Can one reply field make both
// programs agree, or swap both complete answers? Entry requirements and
// request fields suggest edits. Check each on both versions in SQLite.
import {enforcedProgram} from "./compare-rules.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {inspectFact,observed} from "./invariant-samples.mjs";
import {hash,same,wireKey} from "./load.mjs";
import {change} from "./receipt-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {valid} from "./source-inputs.mjs";
import {flagEdits,reversalEdits,reversalLines} from "./paired-reversal.mjs";
import {terminal} from "./write-observer.mjs";

const sides=["previous","current"];
const scalar=x=>Number.isSafeInteger(x) || ["boolean","string"].includes(typeof x);
const field=x=>typeof x==="string" && /^input(\.\w+)*$/.test(x);
const identity=({evidence,...report})=>hash(JSON.stringify(report));

function selection(r,d) {
  const e=r.evidence, source=e.sourceReplay;
  const fromSource=d===source?.change && source.status==="changed";
  const s=e.search;
  if (!(fromSource || d===s?.change && s.status==="changed" && d.kind==="decision" &&
       s.enforcement==="included" && d.replayed===true &&
       s.replayDigest===hash(JSON.stringify([s.before.digest,s.after.digest,d])))) return;
  const inputs=fromSource?d.inputs:d.trace,event=inputs?.at(-1)?.event;
  if (r.status!=="changed" || !/^views\.v[1-9]\d*(\.\w+)*$/.test(d.path) || same(d.before,d.after) ||
      !inputs?.[0]?.init || inputs[0].atMs!==0 || inputs.length>6 || event?.payload===undefined ||
      !event.kind.includes("::")) return;
  const programs=fromSource?source.programs:[s.before,s.after];
  const digests=programs.map(p=>p.digest);
  if (!sides.every((key,i)=>{
    const f=e[key+"Induction"];
    return f?.status==="proved" && f.digest && f.digest===digests[i] && !programs[i].ignoredEnforcements &&
      f.guards?.checked===f.guards?.branches && f.assignments?.open===0 && f.assignments?.unlisted===0 &&
      f.digest===e[key+"Executions"]?.program?.digest;
  })) return;
  const hints=[];
  for (const c of r.changes??[]) {
    if (c.basis!=="source" || !["prerequisite","additional-prerequisite"].includes(c.kind)) continue;
    const who=Number(c.kind==="additional-prerequisite");
    const p=e[sides[who]+"Induction"];
    const row=p.prerequisites?.find(q=>q.kind==="entry" && q.terminal && !q.excluded &&
      q.event===event.kind && c.subject===q.from+" on "+q.event+" → "+q.target && q.facts.some(f=>same(f,c.fact)));
    if (row && [c.fact.a,c.fact.b].some(field) && !Object.keys(c.fact).some(k=>!["a","b","op"].includes(k)))
      hints.push({who,fact:c.fact,from:row.from,target:row.target});
  }
  return {digests,inputs,hints,basis:hash(JSON.stringify([d,digests,hints]))};
}

// Explore one live call at a time. If comparison used an early timeout,
// retry the proposal at the actual configured timeout and recheck both
// starting outputs. Never carry a clock adjustment into a single run.
function build(p,proposal) {
  const path=[];
  for (const item of structuredClone(proposal)) {
    const frame=path.at(-1)?.frame;
    if (!valid(p,item) || item.claimAtMs!==undefined) return;
    if (frame) {
      const [call,extra]=frame.pending,e=item.event;
      if (!call || extra || !e || call.attemptId!==e.attemptId || e.claimGen!==1 ||
          call.kind!==e.kind.split("::")[0] || /::(Expired|UncertainCrash)$/.test(e.kind) ||
          call.safeUntilMs!=null && call.safeUntilMs<=frame.now) return;
      if (e.kind.endsWith("::TimedOut")) item.atMs=frame.now+call.timeoutMs;
      else item.atMs=Math.max(frame.now,item.atMs);
      if (!Number.isSafeInteger(item.atMs) || item.atMs-frame.now>call.timeoutMs ||
          item.atMs-frame.now===call.timeoutMs && !e.kind.endsWith("::TimedOut")) return;
    }
    const step=directReplyStep(p,frame,item,new Set());
    if (!step || step.observation.emits.length || step.frame.timers.length || step.frame.deferred.length) return;
    path.push(step);
  }
  const last=path.at(-1).frame;
  if (!last.pending.length && p.machine.terminalTags.has(last.state.tag)) return path;
}

async function pair(programs,inputs) {
  const paths=programs.map(p=>build(p,inputs));
  if (paths.some(x=>!x)) return;
  const rows=[];
  for (const [i,path] of paths.entries()) {
    const p=programs[i];
    const {calls,commits,selected,requests}=await eventTransaction(p,path,0,{validation:true});
    if (!same(commits.map(c=>c.input),path.map(s=>s.input)) || requests.length!==calls.length ||
        !requests.every(r=>r.status==="Settled") || calls.length+1!==path.length ||
        !selected.out.entered || selected.step.ignored)
      throw new RequestMismatch("Different terminal exchange");
    rows.push({calls,inputs:commits.map(c=>c.input),from:selected.prior.tag,start:selected.context,
      saved:selected.prior.value,answer:terminal(p,commits.at(-1).state)});
  }
  const [x,y]=rows;
  if (x.from===y.from && same(x.inputs,y.inputs) && same(x.calls,y.calls))
    return {inputs:x.inputs,calls:x.calls,from:x.from,answers:rows.map(r=>r.answer),
      vars:rows.map(({start,saved})=>({start,saved,input:x.inputs.at(-1).event.payload}))};
}

function* edits({inputs,vars,answers,from},hint) {
  const {who,fact:f,target}=hint;
  const ctx=vars[who];
  if (hint.from!==from || answers[who].tag===target || answers[1-who].tag!==target ||
      !inspectFact(ctx,f)) return;
  for (const [k,other] of [[f.a,f.b],[f.b,f.a]]) {
    if (!field(k)) continue;
    const a=observed(ctx,k),b=observed(ctx,other);
    if (!scalar(a) || typeof a!==typeof b) continue;
    const values=typeof a==="boolean"?[!a]:typeof a==="number"?[b,b-1,b+1,a-1,a+1]:[b];
    const path=k.split(".").slice(1).map(wireKey);
    for (const v of new Set(values)) {
      if (!scalar(v) || v===a) continue;
      const changed=structuredClone(inputs),reply=changed.at(-1).event;
      let parent=reply,key="payload";
      for (const f of path) {parent=parent[key];key=f;}
      parent[key]=v;
      const diff=change(inputs,changed,true);
      if (!same(diff?.path,[String(inputs.length-1),"event","payload",...path]) ||
          inspectFact({...ctx,input:reply.payload},f)) continue;
      const fixed=typeof other==="string" && other.startsWith("start.") && vars.every(ctx=>observed(ctx,other)===b)
        ? {field:other,value:b}:undefined;
      yield {changed,field:path.join(".")||"reply",a,v,fixed};
    }
  }
}

export async function pairedAnswer(compiler,files,r) {
  const e=r.evidence;
  if (e.migrationHistory?.change || e.upgrade?.change) return;
  const d=e.sourceReplay?.change??e.proof?.change??e.search?.change;
  if (!d) return;
  try {
    const selected=selection(r,d);
    if (!selected) return;
    const {digests,inputs,hints}=selected;
    const programs=await Promise.all(files.map(file=>enforcedProgram(compiler,file)));
    if (programs.length!==2 || programs.some((p,i)=>p.machine.local || p.machine.keyedReplies?.size || p.info.digest!==digests[i])) return;
    const base=await pair(programs,inputs);
    if (!base || !base.answers.every((answer,i)=>same(d.path.split(".").reduce((x,k)=>x?.[k],answer),
      i?d.after:d.before))) return;
    // Cache both successful and refused attempts. A flip can be suggested
    // by an entry condition and later explain a complete reversal.
    const seen=new Map(),controls=[];
    async function retry(inputs) {
      const key=JSON.stringify(inputs);
      if (seen.has(key)) return seen.get(key);
      if (seen.size>=12) return;
      const trial=await pair(programs,inputs);
      const result=trial && same(trial.inputs,inputs) && same(base.calls,trial.calls)?trial:undefined;
      seen.set(key,result);
      return result;
    }
    outer:for (const hint of hints) for (const edit of edits(base,hint)) {
      if (controls.some(c=>c.field===edit.field)) continue;
      if (controls.length>=2) break outer;
      const next=await retry(edit.changed);
      if (!next || !next.answers.every(a=>a.tag===hint.target) || !same(next.answers[0],next.answers[1]) ||
          !same(next.answers[0],base.answers[1-hint.who])) continue;
      controls.push({field:edit.field,before:edit.a,after:edit.v,inputs:next.inputs,
        changed:sides[hint.who],answers:next.answers,...(edit.fixed && {fixed:edit.fixed})});
    }
    let reversed;
    if (!controls.length) for (const {changed,...edit} of reversalEdits(base)) {
      const next=await retry(changed);
      if (!next || !same(next.answers,base.answers.toReversed())) continue;
      reversed={...edit,inputs:next.inputs,answers:next.answers};
      break;
    }
    const switches=[];
    if (!controls.length && !reversed) for (const {changed,...edit} of flagEdits(base)) {
      const next=await retry(changed);
      if (!next) continue;
      const match=base.answers.findIndex(x=>next.answers.every(a=>same(x,a)));
      if (match<0 && !same(next.answers,base.answers.toReversed())) continue;
      switches.push({...edit,result:sides[match]??"swapped",inputs:next.inputs,answers:next.answers});
    }
    if (!controls.length && !reversed && !switches.length) return;
    const report={status:"sampled",digests,basis:selected.basis,path:d.path,
      calls:base.calls,inputs:base.inputs,answers:base.answers,attempts:seen.size,controls,...reversed && {reversed},
      ...(switches.length && {switches}),adjustedClock:!same(inputs,base.inputs),
      scope:"Fresh SQLite runs with guards and simulated replies. Serial requests only. Timeouts run at the configured deadline. A matching example gives no general equivalence or service guarantee."};
    return {...report,evidence:identity(report)};
  } catch (err) {
    return {status:err instanceof RequestMismatch?"disagreement":"unverified",error:err.message};
  }
}

export function pairedAnswerLines(r,d,traceShown=false) {
  try {
    const p=r.evidence.pairedAnswer;
    if (!d || p?.status!=="sampled" || p.evidence!==identity(p) || p.basis!==selection(r,d)?.basis ||
        p.path!==d.path || ![d.before,d.after].every(scalar)) return [];
    if (p.reversed) {
      const lines=reversalLines(p,d);
      return lines.every(x=>x.length<=124)?lines:[];
    }
    const {event,atMs}=p.inputs.at(-1),view=p.path.slice(6);
    if (p.switches) {
      const clock=p.adjustedClock?" (waited for timeout)":"";
      const history=traceShown && !p.adjustedClock && same(p.inputs,d.trace)?
        "SQLite · Kept the same requests and times. Changed only the last reply.":
        "SQLite · "+event.kind+" at "+atMs+" ms"+clock+" · "+JSON.stringify(event.payload);
      const tests=[];
      for (const [result,rows] of Map.groupBy(p.switches,x=>x.result)) {
        const names=rows.map(x=>x.field);
        const effect=result==="swapped"?"answers swapped":
          "both gave "+view+" "+JSON.stringify(result==="previous"?d.before:d.after);
        const choices=names.length===1?names[0]:names.slice(0,-1).join(", ")+" or "+names.at(-1);
        tests.push(choices+" → "+effect);
      }
      const lines=[history,"One flag flipped at a time · "+tests.join(". ")+"."];
      return lines.every(x=>x.length<=124)?lines:[];
    }
    const [a,b]=p.controls;
    const result=JSON.stringify(a.changed==="previous"?d.after:d.before);
    const alternative=b && a.field!==b.field && a.changed===b.changed &&
      a.before===b.before && a.after===b.after && typeof a.before==="boolean";
    const field=alternative?a.field+" and "+b.field+" both":a.field;
    const clock=p.adjustedClock?" (waited for timeout)":"";
    const at=atMs>=1000 && atMs%1000===0?atMs/1000+"s":atMs+" ms";
    const prefix="SQLite · "+event.kind+" at "+at+clock+" · ";
    const given=a.fixed?a.fixed.field+" = "+JSON.stringify(a.fixed.value)+", ":"";
    const history=prefix+(given?given+field+" = ":view+" differed with "+field+" ")+JSON.stringify(a.before)+".";
    const trial=(alternative?"Changing either one alone":"Changing only "+a.field)+
      " to "+JSON.stringify(a.after)+" gave "+view+" "+result+" in both versions.";
    return [history,trial].every(x=>x.length<=124)?[history,trial]:[];
  } catch {return [];}
}

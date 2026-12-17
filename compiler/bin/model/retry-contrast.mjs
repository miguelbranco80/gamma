// A timeout example may give two different inputs the same value. Try
// separating them. Then change just one start field and repeat the whole
// schedule to see whether the two calls can agree as well as differ.
import {enforcedProgram} from "./compare-rules.mjs";
import {readableInputs} from "./example-values.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {change} from "./receipt-run.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {replayRetry} from "./retry-contrast-replay.mjs";
import {distinct} from "./sample-values.mjs";
import {valid} from "./source-inputs.mjs";
import {alternatives} from "./value-probe.mjs";

const bounds={steps:12,examples:24,decisions:512,stores:8,elapsedMs:86400000};
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const timeout=e=>e?.kind.endsWith("::TimedOut");

function* histories(p,{inputs,state,timers,request}) {
  if (request) { yield inputs; return; }
  const {atMs}=inputs.at(-1);
  if (timers.length===1) {
    const [{name:kind,due:at}]=timers;
    yield [...inputs,{atMs:Math.max(at,atMs),event:{kind,timerId:1,payload:{at}}}];
  }
  for (const kind of Object.keys(p.machine.source.states[state.tag].on)) {
    if (p.layout.events[kind]===null) yield [...inputs,{atMs,event:{kind}}];
  }
}

// Keep only a single live attempt, claimed promptly, followed by its
// own reply. A final alarm or caller may queue the next attempt.
function predict(p,inputs,i,explored,gaps) {
  const path=[];
  for (const input of structuredClone(inputs)) {
    const prev=path.at(-1)?.frame, {atMs,event}=input;
    if (explored.decisions>=bounds.decisions || !Number.isSafeInteger(atMs) || atMs>bounds.elapsedMs ||
        atMs<(prev?.now??0) || !valid(p,input)) return;
    const cmd=prev?.pending[0];
    if (cmd) {
      const dt=atMs-prev.now;
      if (event.attemptId!==cmd.attemptId || event.claimGen!==1 || event.kind.split("::")[0]!==cmd.kind ||
          (timeout(event)?dt!==cmd.timeoutMs:dt>=cmd.timeoutMs)) return;
    } else if (event?.attemptId) return;
    if (event?.timerId && !same(prev.timers,[{name:event.kind,due:event.payload.at}])) return;
    explored.decisions++;
    const step=directReplyStep(p,prev,input,gaps);
    if (!step || step.observation.done || step.observation.emits.length || step.frame.deferred.length) return;
    const {pending,timers}=step.frame;
    if (pending.length>1 || pending.length && timers.length) return;
    if (pending[0]?.safeUntilMs!=null && pending[0].safeUntilMs<=atMs) return;
    path.push(step);
  }
  const before=path[i-1].frame, after=path.at(-1).frame;
  const [first]=before.pending, [retry]=after.pending;
  if (!first || first.kind!==retry?.kind || retry.attemptId!==first.attemptId+1 ||
      !same(before.state,after.state) || !same(before.state.value,path[i].frame.state.value) ||
      path.slice(0,i-1).some(s=>s.frame.pending[0]?.kind===first.kind)) return;
  return {path,i,first,retry};
}

// If the two bodies already agree, perturb a value from that body in
// one start field. If they differ, try making them agree. The resulting
// histories must exhibit both outcomes whichever order we tried first.
function substitutions(payload,pairs=new Map()) {
  for (const v of Object.values(payload??{})) {
    if (typeof v==="object") substitutions(v,pairs);
    else if (typeof v==="boolean") pairs.set(v,[!v]);
    else if (typeof v==="number") pairs.set(v,[v+1,v-1]);
    else if (typeof v==="string") pairs.set(v,[v+"-2"]);
  }
  return pairs;
}

function propose(p,inputs,i,explored,gaps) {
  const base=predict(p,inputs,i,explored,gaps);
  if (!base) return;
  const a=base.first.payload, b=base.retry.payload, diff=change(a,b,true);
  if (!diff && !same(a,b)) return;
  const pairs=diff?new Map([[diff.before,[diff.after]]]):substitutions(a);
  for (const init of alternatives(inputs[0].init,pairs,p.key)) {
    if (explored.decisions>=bounds.decisions) { gaps.add("Decision budget");return; }
    const other=predict(p,inputs.with(0,{...inputs[0],init}),i,explored,gaps);
    if (!other) continue;
    const [trial,control]=diff?[base,other]:[other,base];
    const {first,retry}=trial, field=change(first.payload,retry.payload,true);
    const start=change(trial.path[0].input.init,control.path[0].input.init,true);
    if (field && start && field.before===start.before && field.after===start.after &&
        same(control.first,{...first,payload:retry.payload}) && same(control.retry,retry) &&
        control.path.every((s,j)=>same(s.steps,trial.path[j].steps))) return {trial,control};
  }
}

export async function retryContrast(compiler,file,digest,e) {
  const hints=checkedRemoteRules(e?.remoteRules,digest)
    .filter(r=>!r.claim.peer && r.event.endsWith("::TimedOut")).flatMap(r=>r.examples)
    .filter(x=>!x.terminal && same(x.prior.value,x.state.value) && (!x.request || x.request.kind===x.source.kind) &&
      x.inputs.length<bounds.steps && x.inputs.every(y=>!y.event?.timerId && y.claimAtMs===undefined &&
        !/::(Expired|UncertainCrash)$/.test(y.event?.kind)));
  if (!hints.length) return;
  const rows=[], gaps=new Set(), explored={examples:0,decisions:0,stores:0};
  const report={digest,bounds,explored,rows,
    scope:"Two fresh SQLite runs per example. Only one start field varies. Times and simulated replies stay fixed. Within each run the saved state matches at both handoffs.",
    limits:"After a timeout, retry immediately or after one alarm or caller. No concurrent requests or restarts. Other schedules and recipient effects remain open. A change can be intentional."};
  try {
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest && !p.machine.local,"Need the same standalone program");
    let fresh;
    search: for (const hint of hints) for (const trace of histories(p,hint)) {
      if (explored.examples>=bounds.examples || explored.decisions>=bounds.decisions || explored.stores>=bounds.stores) {
        gaps.add("Search budget");break search;
      }
      explored.examples++;
      const key=Object.keys(hint.source.payload??{})[0], i=hint.inputs.length-1;
      const named=readableInputs(trace,key);
      for (const inputs of distinct([named.next().value,named.next().value,trace].filter(Boolean))) {
        if (explored.decisions>=bounds.decisions) {gaps.add("Decision budget");break search;}
        const pair=propose(p,inputs,i,explored,gaps);
        if (!pair) continue;
        fresh??=await enforcedProgram(compiler,file,p);
        rows.push(await replayRetry(fresh,pair,explored));
        break;
      }
    }
    report.status=rows.length?"sampled":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedRetryContrasts(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="sampled" || report.evidence!==stamp(report)) return [];
  return report.rows;
}

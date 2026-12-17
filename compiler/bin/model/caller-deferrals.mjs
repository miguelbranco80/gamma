// Complete the direct caller inventory when some input can be deferred.
// Search only supplies witnesses. Each credited cell needs a structural
// dispatch check and a new SQLite history, including handler-only cells.
import {ContractError} from "../../../runtime/src/index.ts";
import {deferralTrial} from "./caller-deferrals-run.mjs";
import {deferralInventory} from "./caller-deferrals-source.mjs";
import {candidates} from "./compare-probe.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {starts} from "./decision-model.mjs";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";

const bounds={arguments:4,steps:12,probes:6,decisions:800,stores:64,elapsedMs:86400000};
const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const body=({kind,payload})=>({kind,...payload!==undefined && {payload}});
const seeds=(p,frame,event,gaps)=>inputsFor(p,{event,fields:{now:frame.now}},frame,gaps)
  .filter(input=>valid(p,input) && input.atMs<=bounds.elapsedMs);

function* choices(p,path,claim,gaps) {
  const frame=path.at(-1)?.frame;
  if (!frame) return yield* starts([p],bounds);
  for (const {state,event,kind} of claim.rows) if (state===frame.state.tag) {
    const inputs=seeds(p,frame,event,gaps);
    // Vary the data between a handled input and a later deferred one.
    if (kind==="handler" && inputs.length>1) [inputs[0],inputs[1]]=[inputs[1],inputs[0]];
    for (const input of inputs) yield {...input,event:{...input.event,eventId:"caller-"+path.length}};
  }
  for (const event of [...p.machine.inputs.replies,...p.machine.inputs.timers]) {
    if (/::(Expired|UncertainCrash)$/.test(event) || p.machine.source.states[frame.state.tag].defer.includes(event)) continue;
    yield* seeds(p,frame,event,gaps);
  }
}

// When possible put another input in front of this one. An ignore
// must leave that row alone. A defer must preserve it and append.
function buffered(p,path,row,step,gaps) {
  if (row.kind==="handler") return;
  const frame=path.at(-1).frame;
  const available=p.machine.source.states[row.state].defer.filter(k=>p.machine.inputs.events.has(k));
  const earlier=available.find(k=>k!==row.event)??available[0];
  if (!earlier) return;
  const inputs=seeds(p,frame,earlier,gaps);
  const seed=inputs.find(x=>!same(x.event.payload,step.input.event.payload))??inputs[0];
  if (!seed) return;
  const prefix=decideEarly(p,frame,{...seed,event:{...seed.event,eventId:"earlier"}});
  checkEarly(prefix?.steps[0].deferred,"Different earlier deferral");
  return {path:[...path,prefix],step:decideEarly(p,prefix.frame,step.input)};
}

async function search(p,fresh,claim,explored,gaps) {
  const samples=[],seen=new Set(),todo=[[]];
  for (const path of todo) {
    if (path.length>=bounds.steps) { gaps.add("steps"); continue; }
    const frame=path.at(-1)?.frame;
    for (const {input,execute} of candidates([p],choices(p,path,claim,gaps),bounds.probes)) {
      if (samples.length===claim.rows.length) return samples;
      if (explored.decisions>=bounds.decisions || explored.stores>=bounds.stores) { gaps.add("budget"); return samples; }
      if (!valid(p,input)) continue;
      explored.decisions++;
      let step;
      try { step=execute(()=>decideEarly(p,frame,input)); }
      catch (e) {
        if (!fault(e) && !(e instanceof ContractError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (!step) continue;
      const cell=claim.rows.findIndex(r=>r.state===frame?.state.tag && r.event===input.event?.kind);
      if (cell>=0 && !samples.some(s=>s.cell===cell)) {
        const row=claim.rows[cell];
        const trial=buffered(p,path,row,step,gaps)??{path,step};
        explored.stores++;
        try { samples.push({cell,...await deferralTrial(p,fresh,row,trial.path,trial.step)}); }
        catch (e) {
          if (e instanceof RequestMismatch) throw e;
          gaps.add(e.message.slice(0,125));
        }
      }
      if (step.observation.done || step.frame.deferred.length || step.steps[0].ignored) continue;
      // This pruning can miss a reachable tag. Never infer an
      // exclusion or an ignore from a missing path.
      const key=JSON.stringify([step.frame.state.tag,step.frame.pending.map(q=>q.kind)]);
      if (!seen.has(key)) { seen.add(key); todo.push([...path,step]); }
    }
  }
  return samples;
}

export async function callerDeferrals(compiler,file,digest) {
  const explored={decisions:0,stores:0}, gaps=new Set();
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    digest=plan.digest;
    if (!plan.callers.length) return;
    const p=await enforcedProgram(compiler,file);
    if (!Object.values(p.machine.source.states).some(b=>b.defer.length)) return;
    const fresh=await enforcedProgram(compiler,file,p);
    const claim=deferralInventory(plan,p,fresh);
    const samples=await search(p,fresh,claim,explored,gaps);
    const report={status:"analyzed",digest,claim,samples,bounds,explored,gaps:[...gaps],
      scope:"A new, valid caller input committed directly in the named active state on this build. An ignore leaves machine data and queued work alone. A defer also appends the caller input. Both record a supplied event ID.",
      limits:"Fresh starts and simulated clocks and adapters. The switch check trusts generated handler bodies and normal SQLite dispatch. It does not establish later entry, replay, consumption, or the effects of an explicit handler."};
    return {...report,evidence:stamp(report)};
  } catch (e) {
    return {status:e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified",
      digest,error:e.message.slice(0,190)};
  }
}

export function checkedDeferrals(report,digest) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return;
    const {live,finals,callers,rows,dispatcher}=report.claim;
    requireThat(dispatcher && rows.length && new Set([...live,...finals]).size===live.length+finals.length &&
      new Set(callers).size===callers.length && rows.every(r=>["defer","ignore","handler"].includes(r.kind)) &&
      same(rows.map(r=>[r.state,r.event]),live.flatMap(s=>callers.map(e=>[s,e]))),
      "Incomplete caller table");
    const covered=new Set();
    for (const {cell,inputs,prior,before,inbox,state,revision,version,deferred,duplicate} of report.samples) {
      const row=rows[cell], {event}=inputs.at(-1);
      requireThat(row && !covered.has(cell) && inputs[0].init && prior.tag===row.state && row.event===event.kind &&
        event.eventId && duplicate && deferred===(row.kind==="defer") && version===revision+Number(!deferred) &&
        (row.kind==="handler" || same(prior,state)) && same(inbox,deferred?[...before,body(event)]:before),
        "Different or missing direct caller sample");
      covered.add(cell);
    }
    return {live,finals,callers,rows:rows.filter((_,i)=>covered.has(i)),open:rows.filter((_,i)=>!covered.has(i))};
  } catch { return; }
}

export function deferralRows(report,digest) {
  const table=checkedDeferrals(report,digest);
  if (!table) return;
  const byState=new Map();
  for (const state of table.live) {
    const lines=[];
    for (const [kind,label] of [["defer","deferred until entry"],["ignore","ignored"]]) {
      const inputs=table.rows.filter(r=>r.state===state && r.kind===kind);
      if (inputs.length) lines.push("  "+inputs.map(r=>r.event).join(", ")+" → "+label);
    }
    if (lines.length) byState.set(state,lines);
  }
  return {...table,byState};
}

export function deferralLines(report,digest) {
  const table=deferralRows(report,digest);
  if (!table?.byState.size) return [];
  const {byState,open}=table;
  const lines=["New caller inputs · valid and committed directly in the named state"];
  for (const [state,group] of byState) for (const line of group)
    lines.push("  "+state+" · "+line.trim());
  if (open.some(r=>r.kind!=="handler")) lines.push("  Some ignores or deferrals have no example.");
  lines.push("  Entry can defer an input again. Terminal entry stops replay.");
  return lines;
}

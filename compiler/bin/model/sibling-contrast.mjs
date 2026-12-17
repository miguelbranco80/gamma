// A missing field in a printed rule is only a search hint. Confirm
// three histories in SQLite and describe just those executions.
import {enforcedProgram} from "./compare-rules.mjs";
import {directTrace,isolatedOutput,replayDirect} from "./direct-contrast-run.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {bounds} from "./interval-contrast-proof.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {examples} from "./sample-values.mjs";
import {substitute} from "./source-inputs.mjs";

const limits={...bounds,values:8};
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const leaves=x=>x && typeof x==="object" ? Object.values(x).flatMap(leaves) : [x];
const parent=key=>key.slice(0,key.lastIndexOf("."));
const value=(input,key)=>observed({input:input.event.payload},key);

function* candidates(plan,rules) {
  for (const r of rules) {
    const {event,state,line}=r;
    if (!plan.callers.includes(event)) continue;
    const h=plan.handlers.find(h=>h.from===state && h.event===event && h.line===line);
    if (!h) continue;
    const fields=Object.keys(h.shape).filter(k=>k.startsWith("input.") && !k.includes("#"));
    if (fields.length<2) continue;
    // A whole-record assignment also covers each of its children.
    const terms=new Set(leaves(r.claim));
    const visible=k=>terms.has(k) || (k.includes(".") && visible(parent(k)));
    for (const field of fields.filter(k=>!visible(k))) for (const peer of fields.filter(visible)) {
      if (parent(field)===parent(peer) && h.shape[field]===h.shape[peer])
        yield {pair:{state,event,field,peer},shape:h.shape,seeds:r.examples};
    }
  }
}

function change(input,key,x) {
  const event=input.event,payload=substitute(event.payload,{[key]:x},["input"]);
  return {...input,event:{...event,payload}};
}

function trial(p,{state,event,field,peer},shape,inputs,explored) {
  if (!inputs?.[0]?.init || inputs.length<2 || inputs.length>limits.steps) return;
  const input=inputs.at(-1),prefix=inputs.slice(0,-1);
  if (input.event?.kind!==event || !input.event.eventId) return;
  const trace=last=>directTrace(p,[...prefix,last],explored,{finalWrite:true});
  const base=trace(input);
  if (base?.at(-2).frame.state.tag!==state) return;
  const end=base.at(-1);
  if (!isolatedOutput(end) || !end.observation.done && !end.queued[0].length) return;
  const {context,state:prior}=base.at(-2).frame;
  const type=shape[field], vars={start:context,saved:prior.value,input:input.event.payload};
  const known=Object.keys(shape).filter(k=>shape[k]===type && k!=="now").map(k=>observed(vars,k));
  const values=new Set([...known,...examples(p,type,limits.values)]);
  function vary(key,predicate) {
    const original=value(input,key);
    let tried=0;
    for (const x of values) {
      if (typeof x!==typeof original || x===original) continue;
      if (++tried>limits.values) break;
      const path=trace(change(input,key,x));
      if (path && isolatedOutput(path.at(-1)) && predicate(path.at(-1))) return path;
    }
  }
  const varied=vary(field,s=>same(s.frame,end.frame) && same(s.observation,end.observation));
  if (!varied) return;
  const control=vary(peer,s=>s.frame.state.tag!==end.frame.state.tag);
  if (control) return {base,varied,control};
}

function audit({event,field,peer,base,varied,control}) {
  const input=base.inputs.at(-1);
  check(base.inputs.length>=2 && input.event?.kind===event && input.event.eventId &&
    field!==peer && field.startsWith("input.") && parent(field)===parent(peer),
    "Expected two fields of the same caller record");
  for (const [key,other] of [[field,varied],[peer,control]]) {
    const x=value(other.inputs.at(-1),key);
    check((["string","boolean"].includes(typeof x) || Number.isSafeInteger(x)) &&
      typeof x===typeof value(input,field) && typeof x===typeof value(input,peer) && x!==value(input,key) &&
      same([...base.inputs.slice(0,-1),change(input,key,x)],other.inputs),
      "Expected a change to one caller field only");
  }
  check((base.done || base.calls.at(-1)?.readonly===false) &&
    same(base.state,varied.state) && same(base.calls,varied.calls) && base.done===varied.done &&
    base.state.tag!==control.state.tag,"Expected matching results and a different control state");
}

export async function siblingContrast(compiler,file,digest,e) {
  if (!digest) return;
  const rules=checkedRules(e.eventRules,digest,{direct:true}).filter(r=>r.complete && !r.claim.timer);
  if (!rules.length) return;
  const rows=[], gaps=new Set(), explored={pairs:0,examples:0,decisions:0,stores:0};
  const report={digest,limits,explored,rows,
    scope:"Three fresh SQLite runs per example. Change one field of the last caller input. Compare saved state and adapter calls to the original run. Change a different field of the original input and compare the state tag.",
    assumptions:"Bounded examples with simulated replies. A field can matter on other paths. No claim about delivery or which checks are required."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    let p,fresh;
    for (const {pair,shape,seeds} of candidates(plan,rules)) {
      if (explored.pairs===limits.pairs || explored.stores+3>limits.stores) {gaps.add("Pair or SQLite budget");break;}
      explored.pairs++;
      p??=await enforcedProgram(compiler,file);
      requireThat(!p.machine.local && p.info.digest===digest,"Need the same standalone machine");
      for (const example of seeds.toReversed()) {
        if (example.batch) continue;
        if (explored.examples===limits.examples || explored.decisions===limits.decisions) {
          gaps.add("Example budget");break;
        }
        explored.examples++;
        const paths=trial(p,pair,shape,example.inputs,explored);
        if (!paths) continue;
        fresh??=await enforcedProgram(compiler,file,p);
        const row={...pair};
        for (const key of ["base","varied","control"]) row[key]=await replayDirect(fresh,paths[key],explored);
        audit(row);
        rows.push(row);
        break;
      }
    }
    if (!explored.pairs) return;
    report.status=rows.length?"sampled":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedSiblingContrasts(report,digest) {
  try {
    if (digest && report?.digest===digest && report.status==="sampled" && report.evidence===stamp(report)) {
      for (const row of report.rows) audit(row);
      return report.rows;
    }
  } catch {return [];}
  return [];
}

export function siblingContrastLines(report,digest) {
  return checkedSiblingContrasts(report,digest).map(({state,event,field,peer,base,varied,control})=>{
    const delta=(key,run)=>{
      const at=x=>JSON.stringify(value(x.inputs.at(-1),key));
      const values=at(base)+" → "+at(run);
      return event+key.slice(5)+(values.length<=56?" ("+values+")":"");
    };
    const write=base.calls.at(-1);
    const action=write?.readonly===false?" and the same "+write.kind+" call":"";
    return "From "+state+", changing only "+delta(field,varied)+" gave the same "+
      base.state.tag+" record"+action+". Changing only "+delta(peer,control)+" instead reached "+
      control.state.tag+".";
  });
}

// The program orders two launch fields and independently relates a
// write to one of them. Try moving the other across the value sent.
// Report executions only. Neither relationship specifies an allowed range.
import {directTrace,isolatedOutput,replayDirect} from "./direct-contrast-run.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {bounds} from "./interval-contrast-proof.mjs";
import {replace,start} from "./interval-contrast-run.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {checkedStart} from "./start-replay.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const sent=(c,field)=>observed({sent:c.payload},field);

// A singleton excluded clause contributes a negated comparison.
// The negation of several conjoined tests need not imply any one of them.
function ordered(cell) {
  const c=cell.condition;
  return c?.all??c?.otherwise?.filter(xs=>xs.length===1).flat()??[];
}

function* candidates(cells,rows) {
  const seen=new Set();
  for (const cell of cells) if (!cell.terminal) for (const {left,right,op,type} of ordered(cell)) {
    if (type!=="number" || !left?.startsWith?.("start.") || !right?.startsWith?.("start.") ||
        left===right || !["<","<=",">",">="].includes(op)) continue;
    const [lo,hi]=op.startsWith("<")===!!cell.condition.all?[left,right]:[right,left];
    for (const {kind,operation,field,facts} of rows) if (kind==="write") {
      for (const [fixed,key,sign] of [[lo,hi,1],[hi,lo,-1]]) {
        if (!facts.some(f=>f.source===fixed && f.event===undefined &&
            f.op===(sign===1?">=":"<=") && f.shift*sign>=0)) continue;
        const id=JSON.stringify([operation,field,fixed,key]);
        if (seen.has(id)) continue;
        seen.add(id);
        yield {operation,field,fixed,key,sign};
      }
    }
  }
}

function trial(p,{field,key,fixed,sign},example,explored) {
  const {inputs,request}=example;
  if (!inputs?.[0]?.init || inputs.length<2 || inputs.length>bounds.steps) return;
  const [a,...later]=inputs, n=sent(request,field), edge=n-sign;
  if (![n,edge,start(a,fixed)].every(Number.isSafeInteger)) return;
  const near=replace(a,key,n), across=replace(a,key,edge), reversed=replace(across,fixed,n);
  if (sign===1 ? start(a,fixed)>edge : start(a,fixed)<edge) return;
  const stopped=directTrace(p,[reversed],explored);
  if (!stopped?.[0].observation.done || stopped[0].queued[0].length) return;
  const run=input=>directTrace(p,[input,...later],explored,{finalWrite:true});
  const at=run(near), beyond=run(across);
  const work=s=>[s.queued,s.frame.pending];
  if (!at || !beyond || !same(at.map(work),beyond.map(work))) return;
  for (const path of [at,beyond]) {
    const last=path.at(-1), [c]=last.queued[0];
    if (!c || c.kind!==request.kind || sent(c,field)!==n || !isolatedOutput(last)) return;
  }
  return {at,beyond,stopped};
}

function audit({operation,field,key,fixed,sign,at,beyond,stopped}) {
  const [a,...later]=at.inputs, [b,...again]=beyond.inputs;
  const c=at.calls.at(-1), n=sent(c,field), edge=n-sign;
  check(c.kind===operation && c.readonly===false && at.calls.slice(0,-1).every(x=>x.readonly) &&
    same(at.calls,beyond.calls) && stopped.calls.length===0 && stopped.done,
    "Expected matching calls and a terminal start without a call");
  check(later.length && same(later,again) && [1,-1].includes(sign) && key!==fixed &&
    [n,edge,start(a,fixed)].every(Number.isSafeInteger) && start(a,key)===n &&
    (sign===1?start(a,fixed)<=edge:start(a,fixed)>=edge) &&
    same(replace(a,key,edge),b) && same(stopped.inputs,[replace(b,fixed,n)]),
    "Expected a one-unit change and a reversal");
}

export async function endpointContrast(compiler,file,digest,e) {
  const facts=e?.currentInduction,limits=facts?.requestLimits;
  if (!digest || facts?.digest!==digest || facts.status!=="proved" || !facts.proof?.digest ||
      limits?.status!=="proved") return;
  const rows=[],gaps=new Set(),explored={pairs:0,examples:0,decisions:0,stores:0};
  const report={digest,bounds,explored,rows,
    scope:"Three fresh SQLite starts. The first two use identical later inputs and adapter calls. The third ends at startup without a call.",
    limits:"Bounded examples, simulated replies. No external effect or business rule is asserted."};
  try {
    const cells=checkedStart(e.startRules,digest)?.claim.cells;
    if (!cells) return;
    let p,fresh,rules;
    for (const pair of candidates(cells,limits.rows)) {
      if (explored.pairs===bounds.pairs) {gaps.add("Pair budget");break;}
      explored.pairs++;
      rules??=[...checkedRules(e.eventRules,digest,{direct:true}),...checkedRemoteRules(e.remoteRules,digest)];
      const seeds=rules.flatMap(r=>r.examples).filter(x=>!x.batch && x.request?.kind===pair.operation && !x.request.readonly);
      for (const example of seeds) {
        if (explored.examples===bounds.examples || explored.decisions===bounds.decisions) {
          gaps.add("Example budget");break;
        }
        explored.examples++;
        p??=await enforcedProgram(compiler,file);
        requireThat(!p.machine.local && p.info.digest===digest,"Need the same standalone machine");
        const paths=trial(p,pair,example,explored);
        if (!paths) continue;
        if (explored.stores+3>bounds.stores) {gaps.add("SQLite budget");break;}
        fresh??=await enforcedProgram(compiler,file,p);
        const row={...pair,at:await replayDirect(fresh,paths.at,explored),beyond:await replayDirect(fresh,paths.beyond,explored),
          stopped:await replayDirect(fresh,paths.stopped,explored)};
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

export function checkedEndpoints(report,digest) {
  try {
    if (digest && report?.digest===digest && report.status==="sampled" && report.evidence===stamp(report)) {
      for (const row of report.rows) audit(row);
      return report.rows;
    }
  } catch {return [];}
  return [];
}

export function endpointContrastLines(report,digest) {
  return checkedEndpoints(report,digest).map(({operation,field,key,fixed,at,beyond,stopped})=>{
    const n=start(at.inputs[0],key), edge=start(beyond.inputs[0],key);
    const describe=(run,k)=>k+" = "+start(run.inputs[0],k);
    return operation+field.slice(4)+" was "+n+" with "+key+" = "+n+" and again with "+key+
      " = "+edge+". Only that start field changed. With "+describe(stopped,fixed)+" and "+
      describe(stopped,key)+", the program finished at launch without a call.";
  });
}

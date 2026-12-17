// Is each request column equal to a value in a saved record, yet no
// single present record explains the whole tuple? Do not assume that
// mixing records is wrong. Give the reviewer an actual queued request.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {recordGroups,recordProof} from "./event-records-proof.mjs";
import {checkedRules,replayEvent} from "./event-replay.mjs";
import {eventRule} from "./event-rules.mjs";
import {eventSamples,eventWords} from "./event-words.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const bounds={...prefixLimits,steps:8,perGoal:12,goals:4,decisions:160,stores:12,
  groups:8,slots:4,width:8,arguments:16};
const stamp=({evidence,...other})=>hash(JSON.stringify(other));

function witness({columns,slots},{prior,request}) {
  const scalar=(v,t)=>t==="String"?typeof v==="string":t==="Bool"?typeof v==="boolean":Number.isSafeInteger(v);
  const take=(v,t)=>{
    checkEarly(scalar(v,t),"Incomplete record field");
    return v;
  };
  const records=slots.map(({field,optional})=>{
    let value=observed({saved:prior.value},field);
    if (optional) {
      if (value?.tag==="None") return null;
      checkEarly(value?.tag==="Some","Missing optional record");
      value=value.value;
    }
    return columns.map(c=>take(observed({value},"value."+c.source),c.type));
  });
  const queued=columns.map(c=>take(observed({sent:request.payload},c.sent),c.type));
  checkEarly(queued.every((x,i)=>records.some(r=>r && r[i]===x)),"Request field outside every present record");
  const hits=records.flatMap((r,i)=>same(r,queued)?[i]:[]);
  return {records,queued,hits};
}

// The solver supplies only candidate inputs. Recompute the measured
// tuple from the state observed before dispatch and the actual outbox.
async function confirm(plan,p,fresh,claim,row,{proved,goals}) {
  const gaps=new Set(), todo=new Set(goals.map(x=>x.target)), search={explored:{assignments:0,decisions:0,stores:0}};
  const counters=search.explored;
  const full=()=>!todo.size || counters.decisions>=bounds.decisions || counters.stores>=bounds.stores;
  async function visit(steps,target,path=[]) {
    const step=steps[path.length], frame=path.at(-1)?.frame;
    if ((frame?.state.tag??null)!==step.from) return;
    const seeds=inputsFor(p,step,frame,gaps);
    for (const input of eventSamples(plan,step,frame,seeds)) {
      if (full() || !todo.has(target)) return;
      if (input.event && p.machine.inputs.events.has(input.event.kind))
        input.event.eventId="record-"+path.length;
      if (!valid(p,input)) continue;
      counters.decisions++;
      let next;
      try { next=decideEarly(p,frame,input); }
      catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (next?.steps.length!==1 || next.steps[0].ignored || next.steps[0].deferred) continue;
      const more=[...path,next];
      if (more.length<steps.length) {
        if (next.frame.state.tag===step.to) await visit(steps,target,more);
        continue;
      }
      if (next.queued[0]?.[0]?.kind!==row.operation) continue;
      counters.stores++;
      const run=await replayEvent(fresh,more,claim);
      if (run.index!==row.index) continue;
      const {inputs,prior,request}=run;
      checkEarly(request.kind===row.operation && request.status==="Pending" && request.claimGen===0,
        "Different request at record comparison");
      const sample=witness(row,run), {hits}=sample;
      checkEarly(!proved || hits.length,"Committed request refutes a shared record");
      if (hits.length>1 || !todo.delete(hits[0]??"mixed")) continue;
      row.examples.push({inputs,prior,request,...sample});
    }
  }
  for (const {steps,target} of proposals(plan,goals,search,gaps,bounds)) {
    if (todo.has(target)) await visit(steps,target);
    if (full()) break;
  }
  row.explored=counters;
  if (todo.size) {
    row.gaps=[...gaps];
    row.reason=proved?"Missing distinct SQLite matches":"No mixed SQLite request confirmed";
  } else row.status=proved?"proved":"mixed";
}

export async function recordMatches(compiler,file,digest,e={},out) {
  const jobs=checkedRules(e.eventRules,digest,{direct:true}).filter(({claim})=>
    !claim.boundary && !claim.taskStop && !claim.timer && claim.cells.some(c=>c.queue && !c.selection));
  if (!jobs.length) return;
  const rows=[], report={digest,status:"analyzed",rows,bounds,
    scope:"One committed caller exit, one request and repeated records of the same declared type. "+
      "Each source field must match one distinct request field of the same scalar type across the exit. "+
      "Matching means equality of values. Trust the compiler projection, Z3 and runtime.",
    limits:"Bounded SQLite histories. Ambiguous mappings omitted. "+
      "No assertion about intended pairings, provenance, delivery or recipients."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    let p,fresh,groups=0;
    for (const job of jobs) {
      const original=plan.handlers.find(x=>x.from===job.state && x.event===job.event && x.line===job.line);
      requireThat(original,"Missing record decision");
      const h=eventWords(plan,original);
      const names=new Set([...Object.keys(h.shape),...Object.keys(h.slots)]
        .filter(k=>/^saved\.\w+\./.test(k)).map(k=>k.split(".")[1]));
      if (names.size<2) continue;
      p??=await enforcedProgram(compiler,file);
      requireThat(p.info.digest===digest,"Changed record program");
      let partition;
      for (const cell of job.claim.cells) {
        if (!cell.queue || cell.selection) continue;
        const r=h.routes[cell.index], [s]=r.sends;
        requireThat(r.line===cell.line && s?.operation===cell.queue.operation && s.line===cell.queue.line,
          "Different record exit");
        for (const group of recordGroups(p,h,s,bounds)) {
          if (++groups>bounds.groups) { report.truncated=true; break; }
          partition??=eventRule(plan,p,original);
          requireThat(same(partition.claim,job.claim) && hash(partition.script)===job.proof.digest,"Changed record rule");
          const law=recordProof(plan,h,r,group,bounds);
          if (!law) continue;
          const {claim,script,expected}=law;
          const proof={digest:hash(script),expected};
          const row={state:h.from,event:h.event,line:h.line,index:cell.index,operation:s.operation,site:s.line,
            ...claim,proof,status:"open",examples:[]};
          rows.push(row);
          if (out) {
            proof.file="event-record-"+rows.length+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          fresh??=await enforcedProgram(compiler,file,p);
          await confirm(plan,p,fresh,partition.claim,row,law);
        }
      }
    }
    if (!rows.length && !report.truncated) return;
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
    for (const row of rows) row.status="open";
  }
  return report;
}

// Bind the answer to the exact result columns and to the actual
// measurements. An eligible slot is an equality, never an inferred ID.
function confirmed(r) {
  const answers=r.proof?.expected, n=r.slots.length;
  if (!r.proof?.digest || answers?.[0]!=="sat" || n<2 || r.columns.length<2 ||
    answers.slice(1,-n-1).filter(a=>a==="unsat").length!==r.columns.length ||
    new Set(r.columns.map(c=>c.sent)).size!==r.columns.length) return false;
  const alone=answers.slice(-n).flatMap((x,i)=>x==="sat"?[i]:[]);
  const actual=[];
  for (const sample of r.examples) {
    const {request,records,queued,hits}=sample;
    if (request.kind!==r.operation || request.status!=="Pending" || request.claimGen!==0 ||
        hits.length>1 || !same(witness(r,sample),{records,queued,hits})) return false;
    actual.push(...hits);
  }
  if (r.status==="mixed") return answers.at(-n-1)==="sat" && r.examples.length===1 && !actual.length;
  return r.status==="proved" && answers.at(-n-1)==="unsat" && alone.length>=2 &&
    actual.length===r.examples.length && same(alone,actual.sort((a,b)=>a-b));
}

export function checkedRecords(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
  try { return report.rows.filter(confirmed); }
  catch { return []; }
}

export function recordLines(report,digest,brief=false) {
  if (!digest || report?.digest!==digest) return [];
  if (report.status==="disagreement") return brief?[]:["SQLite and the record check disagree. "+report.error];
  if (report.status==="unverified") return brief?[]:["Record comparison unavailable. "+report.error];
  const lines=[];
  for (const row of checkedRecords(report,digest)) {
    const {slots,columns}=row;
    const pair="("+columns.map(c=>c.sent.slice(5)).join(", ")+")";
    const by="("+columns.map(c=>c.source).join(", ")+")";
    const label=row.state+" + "+row.event+" · exit "+(row.index+1)+" · "+row.operation+" "+pair;
    if (row.status==="proved") {
      if (brief) continue;
      lines.push(label+" matches one present "+row.record+" "+by+" whenever this decision commits.",
        "  Compared "+slots.map(s=>s.field).join(", ")+". SQLite confirmed "+row.examples.length+" distinct choices.");
    } else {
      const [{records,queued}]=row.examples;
      const tuple=xs=>xs?"("+xs.map(x=>JSON.stringify(x)).join(", ")+")":"absent";
      const fields=slots.map((s,i)=>s.field+" "+tuple(records[i]));
      if (brief) {
        const title=row.operation+" "+pair+" can combine values from different saved records.";
        const run="SQLite · "+fields.join(", ")+". Queued "+tuple(queued)+".";
        return [title.length<=126?title:"One request combines values from different saved records.",
          run.length<=126?run:"The detailed SQLite example shows the records and the unmatched request."];
      }
      lines.push(label+" can combine values from different records at L"+row.site+".",
        "  SQLite · "+row.record+" "+by+" · "+fields.join(", ")+". Queued "+tuple(queued)+".");
    }
  }
  if (!brief && report.evidence===stamp(report)) {
    for (const r of report.rows) if (r.status==="open")
      lines.push("Open · "+r.operation+" and saved "+r.record+" records. "+r.reason+".");
    if (report.truncated) lines.push("Additional record groups exceeded the search budget.");
  }
  return lines;
}

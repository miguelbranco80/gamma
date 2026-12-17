// Public fields on the task side of a remote commit. Bind a genuine
// Writer for the SQLite histories. Its own delivery is a later decision.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {show} from "./decision-formula-text.mjs";
import {valueText} from "./event-rule-text.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {taskReadRule} from "./reply-task-proof.mjs";
import {taskReadBounds,taskReadExamples} from "./reply-task-run.mjs";
import {beforeHandoff} from "./scripted-peer.mjs";

const group=r=>JSON.stringify([r.state,r.event]);
const path=f=>[f.view,...f.to].join(".");
const stamp=(digest,writer,{proof,...row})=>hash(JSON.stringify([digest,writer,row,proof.digest,proof.expected,proof.file]));
const manifest=({digest,writer,rows})=>hash(JSON.stringify([digest,writer,rows.map(r=>[r.state,r.event,r.line,r.field,r.status,r.proof?.evidence])]));

function questions(plan,p) {
  return replyInventory(plan,p).rows.filter(({state,event,field,mode,handling})=>{
    if (mode==="local" || handling!=="on" || field.unsupported || !["String","Option"].includes(field.type)) return false;
    const h=plan.handlers.find(h=>h.from===state && h.event===event);
    return h.routes.some(r=>{
      const dest=plan.states.find(s=>s.tag===r.to);
      if (dest.terminal) return Object.keys(dest.slots).some(k=>k.startsWith("saved.#is_"));
      return r.sends.some(s=>s.kind==="local") && plan.viewCopies.some(v=>v.state===r.to && v.variant===null &&
        v.view===field.view && same(v.to,field.type==="Option"?[...field.to,"value"]:field.to));
    });
  }).sort((a,b)=>a.line-b.line);
}

export async function replyTaskReads(compiler,file,digest,projection,out,peer) {
  if (!projection?.views || !Object.keys(projection.views).length) return;
  const rows=[], explored={decisions:0,stores:0,changes:0};
  const report={status:"analyzed",rows,explored,bounds:taskReadBounds,
    scope:"Successful public reads at the direct commit of a matching remote reply to a task with a linked Writer. input is the reply, saved is the prior payload and start is the launch context.",
    limits:"A terminal match on a payload-free outcome or a saved text copy before local delivery. Fresh SQLite tickets use simulated remote services. No claim about delivery, later decisions, evidence acceptance or business intent."};
  try {
    const plan=inductionPlan(compiler,file,digest,{views:true});
    if (!plan.replySchema.task || !plan.replySchema.operations.some(o=>o.mode==="local")) return;
    report.digest=plan.digest;
    const p=await enforcedProgram(compiler,file);
    const jobs=questions(plan,p);
    if (!jobs.length) return;
    requireThat(digest && digest===p.info.digest && same(projection.viewCopies,plan.viewCopies),
      "Missing task digest or changed public copies");
    const fresh=await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,p),peer);
    if (!same(p.machine.source,fresh.machine.source) || !same(p.machine.inputs,fresh.machine.inputs) ||
      !same(p.machine.local,fresh.machine.local) || !same(p.machine.terminalTags,fresh.machine.terminalTags))
      throw new RequestMismatch("Different generated task reply inventory");
    report.writer=fresh.info.local.writer.compiled;
    // Sibling fields must come from the same ticket and committed decision.
    for (const siblings of Map.groupBy(jobs,group).values()) {
      if (rows.length+siblings.length>taskReadBounds.rows) {report.truncated=true; break;}
      const ready=[], gaps=new Set();
      for (const {state,event,line,field} of siblings) {
        const row={state,event,line,field,status:"open"}, n=rows.length;
        rows.push(row);
        try {ready.push({row,n,...taskReadRule(plan,p,projection,row)});}
        catch(e) {row.reason=e.message.slice(0,180);}
      }
      if (!ready.length) continue;
      const [{state,event}]=siblings;
      const h=plan.handlers.find(h=>h.from===state && h.event===event);
      try {
        const examples=await taskReadExamples(plan,p,fresh,h,ready.map(r=>r.claim),explored,gaps);
        for (const [i,{row,n,claim,script,expected}] of ready.entries()) {
          const proof={digest:hash(script),expected};
          if (out) {
            proof.file="reply-task-"+n+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          Object.assign(row,{status:"proved",claim,proof,examples:examples.map(e=>({...e,shown:e.shown[i]}))});
          proof.evidence=stamp(digest,report.writer,row);
        }
      } catch(e) {
        if (e instanceof RequestMismatch) throw e;
        for (const {row} of ready) {
          row.status="open";
          row.reason=e.message.slice(0,180);
          if (gaps.size) row.gaps=[...gaps];
        }
      }
    }
    report.evidence=manifest(report);
  } catch(e) {
    report.status=e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified";
    report.error=e.message.slice(0,180);
    for (const r of rows) r.status="open";
  }
  return report;
}

export function checkedTaskReads(report,digest,writer=report?.writer) {
  if (!digest || digest!==report?.digest || !writer || writer!==report.writer ||
      report.status!=="analyzed" || !Array.isArray(report.rows) || !report.rows.every(Boolean) ||
      report.evidence!==manifest(report)) return [];
  const rows=report.rows.filter(r=>r.status==="proved"), seen=new Set();
  for (const row of rows) {
    const {state,event,line,field,claim,examples,proof}=row, key=JSON.stringify([state,event,field]);
    if (seen.has(key) || !proof?.digest || proof.evidence!==stamp(digest,writer,row) ||
      claim?.state!==state || claim.event!==event || claim.line!==line || !same(field,claim.field) ||
      !claim.cells.length || !same(proof.expected,[...claim.cells.map(()=>"sat"),"unsat"]) ||
      !claim.cells.every((c,i)=>examples.some(e=>e.case===i && !e.change && e.prior.tag===state &&
        e.inputs.at(-1).event.kind===event && e.state.tag===c.to && e.caller.writer===writer &&
        same(e.state,e.caller.state)))) return [];
    seen.add(key);
  }
  return rows;
}

export function taskReadLines(report,digest,brief=false) {
  const lines=[];
  for (const {claim,field,state,event} of checkedTaskReads(report,digest)) {
    if (brief && claim.cells.length>1) continue;
    for (const {to,condition,option,value,variant,call} of claim.cells) {
      const chosen=variant?to+"("+variant+")":to;
      const guard=condition?" if "+show(["and",...condition.rule]):"";
      const x=value && valueText(value,"String");
      const answer=option==="None"?"None":option==="Some"?"Some("+x+")":x;
      let line=state+" · "+event+guard+" → "+chosen+" · "+path(field)+" = "+answer+".";
      if (!brief && call?.shared.length) line+=" "+call.operation+" receives "+x+" in "+
        call.shared.map(k=>k.slice(5)).join(", ")+".";
      if (!brief || line.length<=126 && line.replace(/\s+/g," ")===line)
        lines.push({line,rank:call?2:option?0:1});
    }
  }
  return (brief?lines.sort((a,b)=>b.rank-a.rank).slice(0,2):lines).map(x=>x.line);
}

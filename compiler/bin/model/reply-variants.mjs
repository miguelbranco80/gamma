// Keep the theorem and the concrete checks separate. A row needs both
// the complete source equation and a real commit of every reported case.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {show} from "./decision-formula-text.mjs";
import {valueText} from "./event-rule-text.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {variantRule} from "./reply-variant-proof.mjs";
import {variantBounds,variantExamples} from "./reply-variant-run.mjs";

const stamp=(digest,{proof,...row})=>hash(JSON.stringify([digest,row,proof.digest,proof.expected,proof.file]));
const name=({view,to})=>[view,...to].join(".");

export async function replyVariants(compiler,file,digest,projection,out) {
  if (!projection?.views) return;
  const rows=[], explored={decisions:0,stores:0,changes:0};
  const report={status:"analyzed",rows,explored,bounds:variantBounds,
    scope:"The whole named variant on a successful public read immediately after a matching remote reply commits. input is this reply payload, saved is the prior state payload and start is the launch context.",
    limits:"Fixed constructors per exit. Payloads need a complete scalar or record projection. SQLite checks use fresh instances and simulated services. No claim of delivery, totality, reachability of every value, later decisions or host formatting."};
  try {
    const plan=inductionPlan(compiler,file,digest,{views:true});
    const types=new Map(plan.replySchema.types);
    if (![...types.values()].includes(null)) return;
    const p=await enforcedProgram(compiler,file);
    const jobs=replyInventory(plan,p).rows.filter(r=>r.mode!=="local" && types.get(r.field.type)===null);
    if (!jobs.length) return;
    report.digest=plan.digest;
    requireThat(digest && digest===p.info.digest && same(plan.viewCopies,projection.viewCopies),
      "Missing build digest or changed view copies");
    let fresh;
    for (const job of jobs.sort((a,b)=>a.line-b.line)) {
      if (rows.length>=variantBounds.rows) {report.truncated=true; break;}
      const {state,event,line,field:{view,to,type}}=job;
      const field={view,to,type};
      const row={state,event,line,field,status:"open"}, gaps=new Set();
      rows.push(row);
      try {
        const {claim,script,expected}=variantRule(plan,p,projection,{state,event,line,field});
        const h=plan.handlers.find(r=>r.from===state && r.event===event);
        fresh??=await enforcedProgram(compiler,file,p);
        const examples=await variantExamples(plan,p,fresh,h,claim,explored,gaps);
        const proof={digest:hash(script),expected};
        if (out) {
          proof.file="reply-variant-"+(rows.length-1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        Object.assign(row,{status:"proved",claim,examples,proof});
        proof.evidence=stamp(digest,row);
      } catch(e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
        if (gaps.size) row.gaps=[...gaps];
      }
    }
  } catch(e) {
    report.status=e instanceof RequestMismatch?"disagreement":"unverified";
    report.error=e.message.slice(0,180);
    for (const r of rows) r.status="open";
  }
  return report;
}

export function checkedVariants(report,digest) {
  if (!digest || digest!==report?.digest || report.status!=="analyzed" || !Array.isArray(report.rows)) return [];
  const rows=report.rows.filter(r=>r?.status==="proved");
  const seen=new Set();
  for (const row of rows) {
    const {state,event,line,field,claim,examples,proof}=row, key=JSON.stringify([state,event,field]);
    if (seen.has(key) || !proof?.digest || proof.evidence!==stamp(digest,row) ||
      claim?.state!==state || claim.event!==event || claim.line!==line || !same(field,claim.field) ||
      !claim.cells.length || !same(proof.expected,[...claim.cells.map(()=>"sat"),"unsat"]) ||
      !claim.cells.every((c,i)=>examples.some(e=>e.case===i && !e.change && e.prior.tag===state &&
        e.inputs.at(-1).event.kind===event && e.state.tag===c.to && e.shown.tag===c.tag))) return [];
    seen.add(key);
  }
  return rows;
}

function answer({tag,values,savedRecord}) {
  if (!values.length) return tag;
  const fields=values.flatMap(({tail,value,type})=>{
    if (savedRecord && tail.startsWith(savedRecord+".")) return [];
    return [(tail ? tail.slice(1)+" = " : "")+valueText(value,type)];
  });
  if (savedRecord) fields.push(savedRecord.slice(1)+" = saved");
  return tag+"("+fields.join(", ")+")";
}

export function variantSummary(report,digest,brief=false) {
  const rows=checkedVariants(report,digest);
  const lines=[];
  for (const {state,event,field,claim} of rows) {
    if (brief && claim.cells.length>1) continue;
    for (const cell of claim.cells) {
      const when=cell.condition?" if "+show(["and",...cell.condition.rule]):"";
      const text=state+" · "+event+when+" → "+cell.to+" · "+name(field)+" = "+answer(cell)+".";
      if (!brief || text.length<=126 && text.replace(/\s+/g," ")===text)
        lines.push({text,count:cell.values.length});
    }
  }
  return (brief?lines.sort((a,b)=>b.count-a.count).slice(0,1):lines).map(r=>r.text);
}

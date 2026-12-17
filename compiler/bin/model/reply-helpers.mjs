// Complete equations for scalar results of local view helpers and text
// assembled from multiple fields. Only a committed example for each
// proved case can make an equation eligible for the public summary.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {show} from "./decision-formula-text.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {helperRule} from "./reply-helper-proof.mjs";
import {helperBounds,helperExample,helperExamples} from "./reply-helper-run.mjs";
import {replyInventory} from "./reply-inventory.mjs";

const stamp=(digest,{proof,...row})=>hash(JSON.stringify([digest,row,proof.digest,proof.expected,proof.file]));
const path=f=>[f.view,...f.to].join(".");
const calls=x=>Array.isArray(x) && (x[0]==="call" || x.some(calls));
const reads=x=>!Array.isArray(x) ? 0 : x[0]==="+" ? reads(x[1])+reads(x[2]) : 1;
const target=x=>calls(x) || x?.[0]==="+" && reads(x)>1;

export async function replyHelpers(compiler,file,digest,out) {
  const rows=[],explored={decisions:0,stores:0,changes:0};
  const report={status:"analyzed",rows,explored,bounds:helperBounds,
    scope:"After a matching remote reply commits and the public read succeeds. saved is the prior payload, input is this reply and start is the immutable context. Each text operand is checked in order.",
    limits:"Local pure helpers and scalar fields only. Each reported case has a fresh guarded SQLite example. No proof of delivery, admission, read totality, later observations or host formatting."};
  try {
    const plan=inductionPlan(compiler,file,digest,{views:true});
    const arms=plan.viewExpressions?.arms.filter(a=>target(a.body));
    if (!arms?.length) return;
    const p=await enforcedProgram(compiler,file);
    const jobs=replyInventory(plan,p).rows.filter(j=>j.handling==="on" && j.mode!=="local" &&
      !j.field.unsupported && j.field.type!=="Option" && plan.handlers.some(h=>h.from===j.state && h.event===j.event &&
      h.routes.some(r=>arms.some(a=>a.view===j.field.view && a.state===r.to))));
    if (!jobs.length) return;
    requireThat(digest && digest===p.info.digest,"Missing or stale reply build");
    report.digest=digest;
    let fresh;
    for (const {state,event,line,field} of jobs) {
      if (rows.length>=helperBounds.rows) { report.truncated=true; break; }
      const row={state,event,line,field,status:"open"},gaps=new Set();
      rows.push(row);
      try {
        const {claim,script,expected}=helperRule(plan,p,row);
        const h=plan.handlers.find(h=>h.from===state && h.event===event);
        fresh??=await enforcedProgram(compiler,file,p);
        const examples=await helperExamples(plan,p,fresh,h,claim,explored,gaps);
        const proof={digest:hash(script),expected};
        if (out) {
          proof.file="reply-helper-"+(rows.length-1)+".smt2";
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

export function checkedHelpers(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || !Array.isArray(report.rows)) return [];
  const rows=report.rows.filter(r=>r?.status==="proved"),seen=new Set();
  for (const row of rows) {
    const {state,event,line,field,proof,claim,examples}=row,key=JSON.stringify([state,event,field?.view,field?.to]);
    if (seen.has(key) || !proof?.digest || proof.evidence!==stamp(digest,row) ||
      claim?.state!==state || claim.event!==event || claim.line!==line || !same(claim.field,field) ||
      !claim.cells.length || !same(proof.expected,[...claim.cells.map(()=>"sat"),"unsat"]) ||
      !claim.cells.every((c,i)=>examples.some(e=>e.case===i && !e.change && helperExample(claim,e)))) return [];
    seen.add(key);
  }
  return rows;
}

export function helperSummary(report,digest,brief=false) {
  const lines=[],choices=[];
  for (const {state,event,field,claim} of checkedHelpers(report,digest)) {
    const [a,b]=claim.cells, test=a.condition?.rule;
    if (claim.cells.length===2 && a.to===b.to && test?.length===1 &&
        same(b.condition?.rule,[["not",test[0]]]) && a.parts.length===1 && b.parts.length===1) {
      const answer=show(["ite",test[0],a.parts[0],b.parts[0]]);
      const text=state+" · "+event+" → "+a.to+" · "+path(field)+" = "+answer+".";
      (brief ? choices : lines).push(text);
      continue;
    }
    const cases=claim.cells.map(c=>{
      const when=c.condition ? " if "+show(["and",...c.condition.rule]) : "";
      return state+" · "+event+when+" → "+c.to+" · "+path(field)+" = "+c.parts.map(x=>show(x)).join(" + ")+".";
    });
    if (!brief) lines.push(...cases);
    else if (cases.length===1) lines.push(...cases);
  }
  return brief ? [...choices,...lines].filter(x=>x.length<=126 && x.replace(/\s+/g," ")===x).slice(0,1) : lines;
}

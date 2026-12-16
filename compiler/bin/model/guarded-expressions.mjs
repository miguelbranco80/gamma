// Safety of handler expressions *after* admission. A guard applied to
// an outgoing command is too late to protect expressions producing it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { admittedReplies } from "./admitted-replies.mjs";
import { initialGuards } from "./initial-guards.mjs";
import { and } from "./induction-logic.mjs";
import { hash,requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const limits={sites:64,bytes:4<<20};
const test=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

export async function priorChecks(compiler,file,source,p,gaps) {
  let accepted,start;
  try { accepted=admittedReplies(compiler,file,source,p); }
  catch (e) {gaps.add(e.message.slice(0,140));}
  const plan=accepted?.plan??source;
  try { start=await initialGuards(compiler,file,plan,p); }
  catch (e) {gaps.add(e.message.slice(0,140));}
  if (!accepted && !start) return;
  return {plan,start,replies:accepted?.evidence};
}

// Use one fresh solver scope for the handler domain and another for
// failure. Every earlier decision may have changed the saved data. Only
// the immutable context connects this decision to a successful start.
export function guardedExpressions({plan,start,replies},open,out) {
  const rows=[],queries=[];
  const result={limits,digest:plan.digest,replies,start:start?.evidence,checks:rows,
    scope:"Specific calculations in fresh instances after validated startup or an admitted reply. "+
      "No exclusion of a refusal, no guarantee the site can execute. No old rows, local queues or external effects."};
  for (const target of open) {
    if (rows.length>=limits.sites) break;
    const h=plan.handlers[target.handler],site=h.sites[target.index];
    if (h.from===null || site.text) continue;
    const reply=replies?.sites.find(r=>r.handler===target.handler);
    if (!start && !reply) continue;
    requireThat(site.safe && h.event===target.event && h.from===target.from &&
      target.label===site.label && target.line===site.line,"Wrong expression for admission proof");
    const before=and([h.domain,h.valid,site.when,start?.link(h)??"true"]);
    queries.push(test(before),test(and([before,"(not "+site.safe+")"])));
    rows.push({target,status:"open",afterStart:!!start,afterReply:!!reply});
  }
  if (!rows.length) return result;
  const script="; After admission. For each expression test activation, then activation and failure.\n"+
    plan.smt+(start?.header??"")+queries.join("");
  const answers=solve(script,limits,3500).split("\n");
  requireThat(answers.length===queries.length && answers.every(x=>x==="sat" || x==="unsat"),"Incomplete admission proof");
  for (const [i,row] of rows.entries()) {
    if (answers[2*i]==="unsat") row.reason="No active assignment";
    else if (answers[2*i+1]==="unsat") row.status="proved";
    else row.reason="Possible failure";
  }
  result.proof={digest:hash(script),expected:answers};
  if (out) {
    result.proof.file="expressions-after-admission.smt2";
    writeFileSync(join(out,result.proof.file),script,{flag:"wx"});
  }
  return result;
}

export function guardedLines(report) {
  const rows=report?.afterAdmission?.checks?.filter(r=>r.status==="proved")??[];
  return rows.slice(0,4).map(({target,afterStart,afterReply})=>{
    const premise=[afterStart?"successful startup":"",afterReply?"accepting the reply":""].filter(Boolean).join(" and ");
    const sites=report.afterAdmission.replies?.sites.find(s=>s.handler===target.handler)?.requests;
    const lines=[...new Set(sites?.map(s=>s.line))].sort((x,y)=>x-y);
    const detail=lines.length && lines.length<=5 ? " Checked request"+(lines.length===1?" at line ":"s at lines ")+lines.join(", ")+"." : "";
    return "On "+target.event+", the calculation for "+target.label+" at line "+target.line+" is safe after "+premise+"."+detail;
  });
}

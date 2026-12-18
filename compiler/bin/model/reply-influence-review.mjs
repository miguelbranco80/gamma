// One-file review follows the named fields from requestEchoes. Its
// findings select questions only. Do not give the solver a service law.
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {change} from "./receipt-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {checkedCoverage} from "./reply-coverage.mjs";
import {checkedInfluence,replyInfluence} from "./reply-influence.mjs";
import {influenceExamples} from "./reply-influence-run.mjs";
import {checkedEchoes} from "./request-echoes.mjs";

const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const key=r=>JSON.stringify([r.state??r.from,r.event,r.route,r.line,r.field]);
const get=(x,path)=>path.split(".").reduce((v,k)=>v[k],x);
const both=a=>a.every(Boolean);
const sameView=([a,b])=>same(a,b);

function source(e,digest,out) {
  requireThat(digest && e.currentExecutions?.status==="sampled" && e.currentExecutions.program.digest===digest &&
    e.currentInduction?.digest===digest && e.currentInduction.status==="proved","Missing matching source decisions");
  // General induction gaps also count unrelated suggestions dropped at a
  // search limit. The paired proof checks its own source gaps directly.
  const {guards:g,assignments:a,viewProjection:v}=e.currentInduction;
  requireThat(g?.rows && g.checked===g.branches && g.rows.length===g.branches &&
    a?.open===0 && a.unlisted===0 && a.checked+a.inactive===a.fields &&
    v?.open===0 && v.noResult===0 && v.checked+v.infeasible===v.pairs,"Incomplete decisions or views");
  const coverage=checkedCoverage(e.replyCoverage,digest,e);
  const queries=checkedEchoes(e.requestEchoes,digest,out);
  const questions=new Map(queries.map(r=>[key(r),r]));
  requireThat(queries.length && questions.size===queries.length && coverage && coverage.answers.length===coverage.totals.rows &&
    queries.every(q=>coverage.answers.some(a=>a.state===q.from && a.event===q.event)),
    "Missing checked read requests or replies");
  return questions;
}

// Read back the stored proof and examples together. A stale field, exit,
// build, transcript or different inventory must never produce a claim.
function checked(e,report,out) {
  const {digest,analysis,requests,examples:{results,stats}}=report;
  const questions=source(e,digest,out);
  const rows=checkedInfluence(analysis,digest,out);
  const examples=new Map(results.map(x=>[key(x),x]));
  requireThat(requests===e.requestEchoes.evidence && questions.size===rows.length && rows.length &&
    examples.size===results.length && results.length*2+2*results.filter(x=>x.shared).length===stats.replays,
    "Incomplete continuation evidence");
  const pairs=[];
  for (const r of rows) {
    const id=key(r),q=questions.get(id),x=examples.get(id);
    requireThat(q && q.to===r.to,"Different reply exit");
    questions.delete(id);
    if (x) {
      const c=r.claims,op=x.operation,[a,b]=x.writes;
      const answer=x.read.event, before=get(answer.payload,r.field);
      const read=x.reads.find(s=>s.attemptId===answer.attemptId && s.claimGen===answer.claimGen);
      const d=change(a,b,true);
      const ok=read?.readonly && read.kind===r.event.split("::")[0] && answer.kind===r.event &&
        before===get(read.payload,r.field) && before!==x.changed &&
        !["same","different","unreachable"].includes(q.result) && !["same","unreachable"].includes(q.admission) &&
        c.pair==="open" && c.store==="open" && (sameView(x.initial) || c.viewNow==="open") &&
        (sameView(x.views) && !x.shared || c.viewLater==="open") &&
        x.writes.every(w=>!w || !w.readonly && w.kind===op && w.atMs===x.next.atMs) &&
        (x.output ? both(x.writes) && d?.path.join(".")==="payload."+x.output &&
          d.before===before && d.after===x.changed &&
          ["both","body","field sent."+x.output,"only sent."+x.output].every(k=>c[op+" "+k]==="open") :
          !!a!==!!b && c[op+" presence"]==="open");
      if (!ok) throw new RequestMismatch("Later SQLite handoff disagrees with the read or continuation check");
      examples.delete(id);
    }
    pairs.push({r,q,x});
  }
  requireThat(!examples.size && !questions.size,"Unexpected continuation example");
  return pairs;
}

export async function reviewInfluence(compiler,file,e,out) {
  const digest=e.currentExecutions?.program?.digest;
  try {
    source(e,digest,out);
    const analysis=await replyInfluence(compiler,file,digest,out,e.requestEchoes);
    requireThat(analysis,"No matching read reply exits");
    if (analysis.status!=="analyzed") return analysis;
    const examples=await influenceExamples(compiler,file,analysis,out);
    const report={status:"analyzed",digest,requests:e.requestEchoes.evidence,analysis,examples,
      scope:"Matching successful inputs and clocks after one read reply field differs on the same exit. Examples use fresh SQLite and simulated services. No assumption of delivery or intent."};
    checked(e,report,out);
    return {...report,evidence:stamp(report)};
  } catch (error) {
    const failed=error instanceof CoverageError || error instanceof RequestMismatch;
    return {digest,status:failed?"disagreement":"unverified",error:error.message.slice(0,200)};
  }
}

export function readInfluenceReview(e,out) {
  const report=e.replyInfluence;
  try {
    if (report?.status==="analyzed" && report.evidence===stamp(report))
      return checked(e,report,out && join(out,"current"));
  } catch {}
  return [];
}

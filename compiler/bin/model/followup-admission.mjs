// Prove the whole outgoing group of a reply containing a guarded send.
// Count all sites, including unguarded siblings and repeated operations.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {admittedReplies} from "./admitted-replies.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {requestChecks} from "./event-admission.mjs";
import {followupProof} from "./followup-proof.mjs";
import {followupReplay} from "./followup-replay.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkedRemoteCoverage,remoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {replyInventory} from "./reply-inventory.mjs";

const ordinary=h=>h.event?.includes("::") && !/::(Expired|TimedOut|UncertainCrash)$/.test(h.event);
const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const key=r=>JSON.stringify([r.state,r.event]);
const expected=r=>[...(r.fields.length?["sat","unsat"]:[]),"unsat",...r.sites.map(()=>"sat"),"unsat",
  ...r.examples.flatMap(()=>["sat","unsat"])];

function validate(r) {
  requireThat(r.proof.digest && same(r.proof.expected,expected(r)) && r.sites.some(s=>s.rules.length) &&
    same(r.sites.map(s=>[s.index,s.position]),r.requests.flatMap((n,i)=>Array.from({length:n},(_,j)=>[i,j]))) &&
    r.sites.every(s=>r.examples.some(e=>e.index===s.index && e.active.includes(s.position))),
    "Incomplete follow-up proof");
  for (const e of r.examples) {
    const {event}=e.inputs.at(-1);
    requireThat(e.inputs[0].init && e.prior.tag===r.state && event.kind===r.event &&
      e.source.status==="Settled" && e.source.attemptId===event.attemptId &&
      e.source.claimGen===event.claimGen && e.source.kind===event.kind.split("::")[0] &&
      e.commands.length && e.commands.length===e.active.length && e.commands.every((q,i)=>
        q.attemptId===e.nextAttemptId+i && (!i || e.active[i-1]<e.active[i]) &&
        ["Pending","Dispatched"].includes(q.status) &&
        r.sites.some(s=>s.index===e.index && s.position===e.active[i] && s.operation===q.kind)),
      "Incomplete follow-up history");
  }
}

export async function followupAdmission(compiler,file,digest,out,remote) {
  const rows=[];
  try {
    const raw=inductionPlan(compiler,file,digest,{events:true});
    digest=raw.digest;
    if (!raw.handlers.some(h=>ordinary(h) && h.routes.some(r=>r.sends.length))) return;
    const p=await enforcedProgram(compiler,file), m=p.machine;
    replyInventory(raw,p);
    const guarded=new Set(p.layout.rules?.filter(g=>!g.reply && !g.from).map(g=>g.operation));
    for (const [handler,h] of raw.handlers.entries()) {
      if (ordinary(h) && m.inputs.replies.has(h.event) && h.routes.some(r=>r.sends.some(s=>guarded.has(s.operation))))
        rows.push({handler,state:h.from,event:h.event,line:h.line,requests:h.routes.map(r=>r.sends.length),status:"open"});
    }
    if (!rows.length) return;
    requireThat(!raw.gaps.length && !m.local && !m.keyedReplies?.size && m.protocol.guarded,
      "Need a complete standalone guarded reply projection");
    remote??=await remoteRules(compiler,file,digest);
    if (remote?.status==="disagreement") throw new RequestMismatch(remote.error);
    requireThat(checkedRemoteCoverage(remote,digest),"Missing checked remote coverage for this build");
    const checks=requestChecks(compiler,file,raw,{allRequests:true});
    guardCoverage([p,p],checks,{allRequests:true});
    const admitted=admittedReplies(compiler,file,raw,p), plan=admitted?.plan??raw;
    let fresh;
    for (const [i,row] of rows.entries()) {
      const h=plan.handlers[row.handler];
      const prior=remote.rows.find(r=>key(r)===key(row));
      try {
        requireThat(prior?.status==="proved",prior?.reason??"Missing committed reply cases");
        requireThat(prior.line===h.line && same(prior.requests,row.requests) && !prior.claim.peer,
          "Different reply inventory");
        const reply=admitted?.evidence.sites.find(s=>s.handler===row.handler);
        requireThat(reply || !p.layout.rules.some(g=>g.reply && g.operation+"::"+g.reply===h.event),
          "Unsupported incoming exchange");
        fresh??=await enforcedProgram(compiler,file,p);
        requireThat(same(fresh.machine.source,m.source) && same(fresh.machine.inputs,m.inputs),
          "Changed follow-up dispatch");
        const examples=await followupReplay(p,fresh,prior);
        const {text,expected,sites,fields,incoming}=followupProof(plan,h,p,checks,examples);
        const proof={digest:hash(text),expected};
        const result={...row,status:"proved",proof,sites,fields,incoming,examples,...reply && {reply}};
        validate(result);
        if (out) {
          proof.file="followup-"+(i+1)+".smt2";
          writeFileSync(join(out,proof.file),text,{flag:"wx"});
        }
        Object.assign(row,result);
      } catch (e) {
        if (e instanceof CoverageError || e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
    }
    const report={status:"analyzed",digest,rows,
      scope:"Fresh instances only. After a matching ordinary reply passes admission, every active request of this decision satisfies its payload checks and executable request guards if its argument expressions evaluate.",
      limits:"Only handlers with a guarded request. Assumes the compiler projection and Z3. SQLite examples use simulated adapters. No migrated or imported data, timeout checks, replayed callers, successful commit, delivery or progress."};
    return {...report,evidence:stamp(report)};
  } catch (e) {
    const disagreement=e instanceof CoverageError || e instanceof RequestMismatch;
    return {status:disagreement?"disagreement":"unverified",digest,error:e.message.slice(0,180),
      rows:rows.map(({handler,state,event,line,requests})=>({handler,state,event,line,requests,status:"open"}))};
  }
}

export function checkedFollowups(report,digest) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report) ||
        new Set(report.rows.map(key)).size!==report.rows.length) return [];
    const rows=report.rows.filter(r=>r.status==="proved");
    for (const row of rows) validate(row);
    return rows;
  } catch { return []; }
}

export function openFollowups(report,digest) {
  if (!digest || !report || report.digest!==digest) return [];
  if (report.status==="unverified") return ["Follow-up request checks open · "+report.error];
  if (report.status!=="analyzed" || stamp(report)!==report.evidence) return [];
  return report.rows.filter(r=>r.status==="open").map(r=>"Follow-up request checks open · "+
    r.state+" + "+r.event+" L"+r.line+" · "+r.reason);
}

export function followupLines(report,digest) {
  const rows=checkedFollowups(report,digest);
  return rows.length ? [
    "After an admitted reply on a fresh instance, if the arguments evaluate,",
    "every request made here passes its payload checks and request guards.",
    ...rows.flatMap(r=>["  "+r.state+" + "+r.event+" L"+r.line,
      ...r.sites.map(s=>"    "+s.operation+" L"+s.line+
        (r.sites.length>1?" · exit "+(s.index+1)+", request "+(s.position+1):"")+
        (s.rules.length?" · "+s.rules.map(g=>g.name).join(", "):""))]),
    "Timeouts, later caller replay and commit remain separate checks.",
  ] : [];
}

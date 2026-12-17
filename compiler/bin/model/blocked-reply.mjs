// An answer can pass the exchange and still be unable to commit. Use a
// real, freshly claimed request. Never infer a failed delivery from an
// absent handler example, or generalize one tag to the entire operation.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {blockedProof} from "./blocked-reply-proof.mjs";
import {blockedReplay,refusedDecision} from "./blocked-reply-run.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {actions,starts} from "./decision-model.mjs";
import {decideEarly} from "./early-input-run.mjs";
import {requestChecks} from "./event-admission.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {examples} from "./sample-values.mjs";
import {fault} from "./source-inputs.mjs";

const bounds={arguments:8,payloads:8,steps:4,decisions:100,replay:0,elapsedMs:86400000,proofs:24,rows:8};
const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const expected=["sat","unsat","unsat"];

// Search for the first handoff after init and zero or more callers.
// A sibling, an already active claim or a due timer needs its own ordering.
function* checkpoints(p,explored) {
  const todo=[[]];
  for (const path of todo) {
    const frame=path.at(-1)?.frame;
    const choices=frame?actions([p],[frame],bounds,new Set()):starts([p],bounds);
    for (const input of choices) {
      if (input.event) {
        if (!p.machine.inputs.events.has(input.event.kind)) continue;
        input.event.eventId="before-"+path.length;
      }
      if (explored.decisions>=bounds.decisions) return;
      explored.decisions++;
      let step;
      try { step=decideEarly(p,frame,input); }
      catch (e) { if (fault(e) || e instanceof ContractError) continue; throw e; }
      if (!step || step.steps.length!==1 || step.steps[0].ignored || step.frame.deferred.length ||
          step.observation.done || step.frame.timers.some(t=>t.due<=input.atMs)) continue;
      const more=[...path,step], {pending}=step.frame;
      if (!pending.length && more.length<bounds.steps) todo.push(more);
      if (pending.length===1 && (pending[0].safeUntilMs==null || pending[0].safeUntilMs>input.atMs)) yield more;
    }
  }
}

function trialFor(p,h,frame) {
  const [cmd]=frame.pending, tag=h.event.split("::")[1], shape=p.layout.operations[cmd.kind].replies[tag];
  const crash=tag==="UncertainCrash", timeout=tag==="TimedOut";
  const atMs=frame.now+(crash?1:timeout?cmd.timeoutMs:0);
  const payloads=crash?[{attemptId:cmd.attemptId}]:examples(p,shape,bounds.payloads,[cmd.payload,frame.context]);
  for (const payload of payloads) {
    const event={kind:h.event,attemptId:cmd.attemptId,claimGen:1,...payload!==undefined && {payload}};
    try {
      const trial=refusedDecision(p,frame,{atMs,event});
      if (trial) return trial;
    } catch (err) {
      if (!fault(err) && !(err instanceof ContractError)) throw err;
    }
  }
}

export async function blockedReplies(compiler,file,digest,out) {
  const rows=[], explored={decisions:0,proofs:0}, gaps=new Set();
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    digest=plan.digest;
    const jobs=plan.handlers.filter(h=>h.event?.includes("::") && !h.event.endsWith("::Expired") &&
      h.routes.some(r=>r.sends.length));
    if (!jobs.length || plan.gaps.length) return;
    const p=await enforcedProgram(compiler,file);
    if (p.machine.local || p.machine.keyedReplies?.size) return;
    const guarded=new Set(p.layout.rules?.filter(r=>!r.from && !r.reply).map(r=>r.operation));
    const todo=new Set(jobs.filter(h=>p.machine.inputs.replies.has(h.event) &&
      h.routes.some(r=>r.sends.some(s=>guarded.has(s.operation)))));
    if (!todo.size) return;
    const checks=requestChecks(compiler,file,plan,{allRequests:true});
    guardCoverage([p,p],checks,{allRequests:true});
    let fresh;
    search: for (const path of checkpoints(p,explored)) {
      const {frame}=path.at(-1), [cmd]=frame.pending;
      for (const h of todo) {
        if (h.from!==frame.state.tag || h.event.split("::")[0]!==cmd.kind) continue;
        if (explored.proofs>=bounds.proofs || rows.length>=bounds.rows) break search;
        let trial,proof;
        try {
          trial=trialFor(p,h,frame);
          if (!trial) continue;
          explored.proofs++;
          proof=blockedProof(plan,h,p,checks,trial);
        } catch (err) { gaps.add(err.message.slice(0,140)); continue; }
        if (!proof) continue;
        fresh??=await enforcedProgram(compiler,file,p);
        requireThat(same(fresh.machine.source,p.machine.source),"Different generated reply dispatch");
        const run=await blockedReplay(p,fresh,path,trial);
        const fileProof={digest:hash(proof.script),expected:proof.expected};
        if (out) {
          fileProof.file="blocked-reply-"+(rows.length+1)+".smt2";
          writeFileSync(join(out,fileProof.file),proof.script,{flag:"wx"});
        }
        rows.push({state:h.from,event:h.event,line:h.line,inputs:path.map(s=>s.input),timers:frame.timers,
          ...trial,...run,proof:fileProof});
        todo.delete(h);
      }
      if (!todo.size) break;
    }
    const report={status:"analyzed",digest,rows,bounds,explored,gaps:[...gaps],
      scope:"For each displayed claim at the unchanged fresh checkpoint, no typed matching value of this reply tag can pass the exchange and all outbound request checks at a safe delivery clock from handoff onward.",
      limits:"One example per handler. Simulated clock and adapter. Assumes the compiler projection, Z3, atomic dispatch and no intervening action. Other tags, timers, reissues, callers and future recovery can change the outcome."};
    return {...report,evidence:stamp(report)};
  } catch (e) {
    return {status:e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified",
      digest,error:e.message.slice(0,180)};
  }
}

export function checkedBlockedReplies(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
  return report.rows.filter(r=>{
    const x=r.reopened;
    if (x?.kind==="reissued" && (!r.claim.readonly || !x.duplicate || x.claim.claimGen!==2 ||
      x.claim.attemptId!==r.claim.attemptId || x.image!==x.after || r.final!==x.after)) return false;
    if (x?.kind==="interrupted" && (r.claim.readonly || r.answer.tag!=="UncertainCrash" ||
      r.final!==r.image || x.after!==r.image || x.atMs<=r.input.atMs)) return false;
    return r.proof?.digest && same(r.proof.expected,expected) && r.image && r.image===r.after &&
      r.claim.claimGen===1 && r.claim.claimGen===r.input.event.claimGen && r.claim.attemptId===r.input.event.attemptId &&
      r.claim.kind+"::"+r.answer.tag===r.event && r.event===r.input.event.kind && r.prior.tag===r.state &&
      r.decision.outboxCmds[r.site]?.kind===r.rule.operation && x;
  });
}

// Describe a concrete coincidence without inferring what the fields
// mean or treating the equality as a law about any other request.
function example(r) {
  const sent=r.decision.outboxCmds[r.site], prior=r.claim.payload;
  if (!sent.payload || !prior || typeof prior!=="object" || typeof sent.payload!=="object") return;
  for (const [field,value] of Object.entries(sent.payload)) {
    if (!Object.hasOwn(prior,field) || typeof prior[field]!==typeof value || same(prior[field],value)) continue;
    const names=Object.keys(r.context??{}).filter(k=>same(r.context[k],value));
    const match=names.length===1?" and matched start."+names[0]:"";
    const line="SQLite · "+sent.kind+"."+field+" differed from "+r.claim.kind+"."+field+match+".";
    if (line.length<=120) return line;
  }
}

export function blockedReplyLines(report,digest,short=false) {
  return checkedBlockedReplies(report,digest).flatMap(r=>{
    const {claim,reopened}=r;
    const sample=example(r);
    if (short) return [r.state+" · "+r.event+" cannot commit for this claim. "+r.rule.name+" L"+r.rule.line+
      " rejected "+r.rule.operation+" in SQLite.",sample].filter(Boolean);
    const lines=[r.state+" · "+r.event+" cannot commit for attempt #"+claim.attemptId+", generation "+claim.claimGen+
      " at this unchanged checkpoint.",
    "  In the SQLite trial, "+r.rule.name+" L"+r.rule.line+" rejected "+r.rule.operation+
      " after reply admission. Settlement rolled back."];
    if (sample) lines.push("  "+sample);
    if (reopened.kind==="reissued") lines.push("  On restart the read was issued again. Generation 2 also rolled back.");
    if (reopened.kind==="interrupted") lines.push("  Write interrupted. Recovery rolled back twice before any timer or new handoff.");
    if (reopened.kind==="timer-due") lines.push("  A timer was due on restart. No second read was tested.");
    if (reopened.kind==="retry-open") lines.push("  The later retry remains unverified.");
    if (reopened.kind==="separate-recovery") lines.push("  The abandoned write was present on restart. Recovery remains open.");
    if (reopened.kind==="recovered") lines.push("  On restart UncertainCrash settled the write in "+reopened.state.tag+
      (reopened.retry?" and handed off new attempt #"+reopened.retry.attemptId:"")+".");
    lines.push("  Other replies or intervening decisions may still allow progress.");
    return lines;
  });
}

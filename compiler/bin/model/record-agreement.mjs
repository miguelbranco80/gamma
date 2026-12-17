// The next record and a new request are both outputs of one decision.
// This question is independent of copying an earlier record, which can
// legitimately differ from both. A difference carries no verdict.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {checkedMultiple} from "./event-multiple.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {recordPairs,recordQuestion} from "./record-agreement-proof.mjs";
import {agreementBounds,changedFields,findDifference,verifyDifference} from "./record-agreement-run.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {solve} from "./source-prefix.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const key=r=>JSON.stringify([r.state,r.event,r.line]);
function decisions(e,digest) {
  const rows=[...checkedRules(e.eventRules,digest,{direct:true}),...checkedMultiple(e.eventMultiple,digest),
    ...checkedRemoteRules(e.remoteRules,digest)];
  return rows.filter(r=>r.complete && !r.claim.timer && r.claim.cells.some(c=>c.queue || c.requests?.length));
}

// Use the immediate decision even if another input later changed the
// durable state. An earlier attempt of the same operation is not a match.
function audit(row,rule,equal) {
  check(rule && row.rule===hash(JSON.stringify(rule)) && row.fields.length,"Missing record decision evidence");
  const samples=rule.examples.filter(x=>x.index===row.index);
  check(samples.length,"No example of this record exit");
  let existing;
  for (const x of samples) {
    const direct=x.batch?.order[x.decision];
    const request=x.requests?.[row.ordinal]??x.request;
    check(x.prior.tag===row.state && (direct?.input??x.inputs.at(-1).event).kind===row.event &&
      (!x.batch || direct?.queued[row.ordinal]===request?.attemptId),"Different SQLite record site");
    const changes=changedFields(row,{next:direct?.next??x.state,request});
    check(!equal || !changes.length,"A committed record differs despite an equality proof");
    // A checked direct remote example already has a fresh guarded
    // transaction, including the real peer assignment or recovery
    // where required. Keep the reference to the full audited history.
    if (!existing && changes.length && !x.batch && x.source && x.request && !x.requests && x.schedule)
      existing={ownerSample:rule.examples.indexOf(x),inputs:x.inputs,prior:x.prior,context:x.context,
        first:x.schedule.nextAttemptId,next:x.state,request,source:x.source,changes,...x.assigned && {assigned:true}};
  }
  return existing;
}

export async function recordAgreement(compiler,file,digest,e,out) {
  try {
    const rules=decisions(e,digest);
    if (!rules.length) return;
    const plan=inductionPlan(compiler,file,digest,{events:true}), p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest && !plan.gaps.length,"Missing or changed record projection");
    const rows=[], gaps=new Set(), explored={decisions:0,stores:0};
    const report={status:"analyzed",digest,rows,explored,bounds:agreementBounds,
      scope:"Checked caller and reply decisions before FIFO replay. Unique ordinary paths of a shared named record in the next state and one unconditional request. Equality means all scalar fields agree when this exit commits.",
      limits:"Trust the checked projection, runtime and Z3. Bounded examples use fresh stores and simulated services. No inference about business intent, delivery or the final state after replay."};
    let fresh;
    for (const rule of rules) {
      const h=plan.handlers.find(h=>h.from===rule.state && h.event===rule.event);
      for (const pair of recordPairs(plan,p,h,rule,gaps)) {
        if (rows.length>=agreementBounds.rows) { report.truncated=true; break; }
        const row={...pair,rule:hash(JSON.stringify(rule)),status:"open"};
        rows.push(row);
        try {
          const q=recordQuestion(plan,h,row);
          if (q) {
            const expected=solve(q.script,agreementBounds).split("\n");
            requireThat(expected.length===2 && expected[0]==="sat" && ["sat","unsat"].includes(expected[1]),
              "Inconclusive comparison of record equations");
            row.proof={digest:hash(q.script),expected};
            if (out) {
              row.proof.file="record-agreement-"+rows.length+".smt2";
              writeFileSync(join(out,row.proof.file),q.script,{flag:"wx"});
            }
          }
          const equal=!q || row.proof.expected[1]==="unsat";
          const existing=audit(row,rule,equal);
          if (equal) row.status="equal";
          else if (existing) Object.assign(row,{status:"different",example:existing});
          else {
            requireThat(!p.machine.local,"A different record needs a linked replay");
            if (!fresh) {
              fresh=await enforcedProgram(compiler,file,p);
              check(same(p.machine.source,fresh.machine.source) && same(p.machine.inputs,fresh.machine.inputs) &&
                same(p.machine.terminalTags,fresh.machine.terminalTags),"Changed generated dispatch in record replay");
            }
            const example=await findDifference(plan,p,fresh,h,rule,row,q.goal,explored,gaps);
            requireThat(example,"No committed difference found on the tried paths");
            Object.assign(row,{status:"different",example});
          }
        } catch (err) {
          if (err instanceof RequestMismatch) throw err;
          row.reason=err.message.slice(0,150);
        }
      }
    }
    if (!rows.length) return;
    if (gaps.size) report.gaps=[...gaps];
    return {...report,evidence:stamp(report)};
  } catch (err) {
    const mismatch=err instanceof RequestMismatch || err instanceof CoverageError;
    return {status:mismatch?"disagreement":"unverified",digest,error:err.message.slice(0,180)};
  }
}

export function checkedRecordAgreements(e,digest) {
  const r=e.recordAgreement;
  try {
    if (!digest || r?.digest!==digest || r.status!=="analyzed" || stamp(r)!==r.evidence) return [];
    const source=new Map(decisions(e,digest).map(x=>[key(x),x]));
    return r.rows.filter(row=>{
      if (row.status==="open") return false;
      const rule=source.get(key(row)), equal=row.status==="equal";
      const existing=audit(row,rule,equal);
      const literal=row.fields.every(f=>f.next===f.sent);
      check(literal ? equal && !row.proof : row.proof?.digest &&
        same(row.proof.expected,["sat",equal?"unsat":"sat"]),"Changed record proof");
      if (existing) check(same(existing,row.example),"Changed remote record history");
      else if (!equal) verifyDifference(row,rule.claim,row.example);
      return equal || row.status==="different";
    });
  } catch { return []; }
}

export function recordAgreementLines(e,digest,{first=false,compact=false}={}) {
  const lines=[];
  for (const row of checkedRecordAgreements(e,digest)) {
    if (row.status!=="different") continue;
    const {inputs,changes}=row.example, path=inputs.slice(1).map(i=>i.event.kind).join(" → ");
    const start=row.example.assigned ? "Assigned batch" : "Start";
    lines.push(row.state+" + "+row.event+" · "+row.record+" values differed in one SQLite history.",
      "  "+start+" → "+path+" → "+row.to+" · request #"+row.example.request.attemptId+" at L"+row.site);
    const values=changes.map(c=>row.next+"."+c.path+" = "+JSON.stringify(c.next)+
      " · "+row.operation+row.sent.slice(4)+"."+c.path+" = "+JSON.stringify(c.sent));
    if (compact) return ["SQLite example · "+values[0]+(values.length>1?" · more differences in full review":"")];
    for (const value of values) lines.push("  "+value);
    if (first) break;
  }
  return lines;
}

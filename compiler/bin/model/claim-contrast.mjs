// Keep queue time, claim time and handoff time separate. A saved date
// is a reference point, with no presumed meaning for the application.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {claimQuestions,limits,proveClaim,provedClaim} from "./claim-contrast-proof.mjs";
import {auditClaims,replayClaims} from "./claim-contrast-run.mjs";
import {claimTrials,planClaims} from "./claim-contrast-trial.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const disagreement=e=>e instanceof RequestMismatch || e instanceof CoverageError;

function inventory(plan,{machine,info}) {
  requireThat(!machine.local && info.digest===plan.digest,"Need the same standalone program");
  const {states,init}=machine.source;
  const actual=Object.entries(states).flatMap(([state,s])=>Object.entries(s.on).map(([name,line])=>[state,name,line]));
  const sorted=xs=>xs.map(x=>JSON.stringify(x)).sort();
  check(same(sorted([[null,null,init],...actual]),sorted(plan.handlers.map(h=>[h.from,h.event,h.line]))),
    "Different dispatch handler inventory");
}

export async function claimContrast(compiler,file,digest,e,out) {
  if (!digest) return;
  const rules=checkedRules(e?.eventRules,digest,{direct:true}).filter(r=>r.complete && !r.claim.timer &&
    r.examples.some(x=>x.request?.readonly===false && Number.isSafeInteger(x.request.safeUntilMs)));
  if (!rules.length) return;
  const rows=[],gaps=new Set(),explored={pairs:0,examples:0,decisions:0,stores:0};
  const report={digest,limits,explored,rows,
    scope:"From a fresh start with ordered clocks, opening means initialization in this state or the last arrival from a different state. In this state each listed date stays at its offset from opening. When this handler queues the named write, safe_until minus the saved date is shiftMs for a saved cutoff. For a cutoff measured from queue time, add the elapsed time since opening.",
    assumptions:"Trust the checked projection, Z3 and runtime. No upgrades. Two direct caller times, isolated writes, one worker, simulated times and replies. SQLite observations concern adapter starts and expiry, with no recipient or policy guarantee."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const questions=rules.flatMap(r=>claimQuestions(plan,r));
    if (!questions.length) return;
    const p=await enforcedProgram(compiler,file);
    inventory(plan,p);
    let fresh;
    for (const question of questions) {
      if (explored.pairs===limits.pairs) {gaps.add("Caller budget");break;}
      explored.pairs++;
      try {
        const count=rows.length;
        examples: for (const example of question.examples) {
          requireThat(explored.examples<limits.examples,"Example budget");
          explored.examples++;
          for (const trial of claimTrials(p,question,example,explored)) {
            const {claim}=trial;
            let result=proveClaim(plan,claim);
            // Another stored date can be unrelated to this write.
            if (!result && Object.keys(claim.offsets).length>1) {
              claim.offsets={[claim.key]:claim.offsets[claim.key]};
              result=proveClaim(plan,claim);
            }
            if (!result) {gaps.add("No proved relation to "+claim.key);continue;}
            const jobs=planClaims(p,trial,explored);
            if (!fresh) {
              fresh=await enforcedProgram(compiler,file,p);
              inventory(plan,fresh);
            }
            const row=await replayClaims(fresh,trial,jobs,explored);
            const {proof,script}=result;
            if (out) {
              proof.file="claim-contrast-"+explored.pairs+".smt2";
              writeFileSync(join(out,proof.file),script,{flag:"wx"});
            }
            rows.push({...row,proof});
            break examples;
          }
        }
        if (rows.length===count) gaps.add("No confirmed worker controls for "+question.operation);
      } catch (err) {
        if (disagreement(err)) throw err;
        gaps.add(err.message.slice(0,160));
      }
    }
    report.status=rows.length?"sampled":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=disagreement(err)?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedClaimContrasts(report,digest) {
  try {
    if (digest && report?.digest===digest && report.status==="sampled" && report.evidence===stamp(report)) {
      for (const row of report.rows) {
        if (!provedClaim(digest,row)) return [];
        auditClaims(row);
      }
      return report.rows;
    }
  } catch {return [];}
  return [];
}

export function claimContrastLines(report,digest) {
  const time=n=>n+" ms";
  return checkedClaimContrasts(report,digest).map(({operation,event,key,early,late,points,savedMs})=>{
    const a=early.command.safeUntilMs,b=late.command.safeUntilMs;
    const field=key==="saved"?"the saved date":key;
    const first=points[1].status, last=points.find(p=>p.queue==="late" && p.claimedAtMs===savedMs).status;
    if (a===b && b===savedMs) return event+" at "+time(late.atMs)+" queued "+operation+
      ". A claim 1 ms before "+field+" called the adapter. Delaying the claim or handoff to "+
      time(b)+" gave Expired without a call.";
    const change=a===b ? event+" at "+time(early.atMs)+" or "+time(late.atMs)+
      " gave "+operation+" the same cutoff, "+time(b)+"." :
      "Moving "+event+" from "+time(early.atMs)+" to "+time(late.atMs)+" moved "+operation+
      "’s cutoff from "+time(a)+" to "+time(b)+".";
    const at=first!==last?"the first request expired and the second called the adapter":
      last==="adapter"?"both requests called the adapter":"both requests expired";
    return change+" With claims at "+field+" ("+time(savedMs)+"), "+at+
      ". A 1 ms pause to "+time(b)+" gave Expired without a call.";
  });
}

// The queue offset is the sum of two proved differences. Keep it
// exact even if the individual safe integers sum outside JS's range.
export function claimRuleLines(report,digest) {
  return checkedClaimContrasts(report,digest).map(({state,event,operation,key,from,offsets,shiftMs})=>{
    const delta=BigInt(shiftMs)+(from==="queue"?BigInt(offsets[key]):0n);
    const shift=delta>0n?" + "+delta+" ms":delta<0n?" − "+(-delta)+" ms":"";
    const date=from==="queue"?"queue time":key;
    return "Proved · From a fresh start with ordered clocks, whenever "+state+" + "+event+
      " queues "+operation+", safe_until = "+date+shift+".";
  });
}

export function shortClaimExample(report,digest) {
  for (const {event,key,operation,early,late,savedMs,points} of checkedClaimContrasts(report,digest)) {
    if (early.command.safeUntilMs>=late.command.safeUntilMs || points[1].status!=="expired" ||
        !points.some(p=>p.queue==="late" && p.atMs===savedMs && p.status==="adapter")) continue;
    return "SQLite · "+operation+" at "+key+" ("+savedMs+" ms) expired after "+event+" at "+
      early.atMs+" ms, called the adapter after "+event+" at "+late.atMs+" ms.";
  }
}

// A pair of actual histories selects a terminal and an operation. The
// proof includes other ways to finish there, even a caller bypass.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEffects,CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkViewBasis,matchedReceipt,viewBasis} from "./receipt-evidence.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {checkedConclusions,terminalProof} from "./terminal-amount-proof.mjs";

const seal=value=>hash(JSON.stringify(value));
const stamp=({evidence,...rest})=>seal(rest);
const max=4;
const fileName=i=>"terminal-amounts-"+i+".smt2";
const anyNumber=x=>Number.isSafeInteger(x) || !!(x && typeof x==="object" && Object.values(x).some(anyNumber));
const key=({operation,tag})=>JSON.stringify([operation,tag]);
const complete=f=>f.assignments?.open===0 && f.assignments.unlisted===0 &&
  Number.isInteger(f.guards?.checked) && f.guards.checked===f.guards.branches &&
  f.viewProjection?.open===0 && f.viewProjection.noResult===0 && f.viewProjection.proof?.digest;

function contexts(e,digest) {
  const f=e.currentInduction,x=e.currentExecutions;
  if (!digest || x?.status!=="sampled" || x.program.ignoredEnforcements || x.program.digest!==digest ||
    f?.status!=="proved" || f.digest!==digest || !complete(f)) return [];
  const pairs=[];
  for (const [report,loss] of [[e.receiptPaths,"TimedOut"],[e.reopenedReceipts,"UncertainCrash"]]) {
    if (report?.status!=="sampled" || report.program.digest!==digest || report.program.ignoredEnforcements) continue;
    for (const s of report.samples) {
      const {write,direct,recovered}=s;
      const tag=direct.ending.tag;
      if (tag!==recovered.ending.tag || !anyNumber(write.payload) ||
        !anyNumber(direct.ending.views) && !anyNumber(recovered.ending.views)) continue;
      matchedReceipt(s,s,loss);
      const l=direct.history.inputs[0].event,r=recovered.history.inputs[1].event;
      pairs.push({operation:write.kind,tag,write,loss,events:[l.kind,r.kind],reference:seal(s),
        direct:direct.ending,recovered:recovered.ending});
    }
  }
  return pairs;
}

function agrees(n,s,{below,above,formula}) {
  if (!Number.isSafeInteger(n) || below && n<s || above && n>s) return false;
  if (!formula) return true;
  const v=BigInt(s)+BigInt(formula.shift);
  return BigInt(n)===(formula.floor===0 && v<0n?0n:v);
}

function audit(result,pairs) {
  requireThat(result.sites.length && result.rows.length && pairs.length && checkedConclusions(result),
    "Missing terminal questions");
  for (const row of result.rows) {
    requireThat(pairs.length===row.samples.length,"Missing receipt trial");
    for (const [i,p] of pairs.entries()) {
      const {loss,events,direct,recovered,write}=p;
      const sent=observed({sent:write.payload},row.sent);
      const display=[direct,recovered].map(x=>observed(x.views,row.view)??null);
      requireThat(same({sent,loss,display},row.samples[i]),"Different observed terminal quantity");
      for (const q of row.groups) if (q.proved) for (const [j,n] of display.entries()) {
        if (!q.event || events[j]===q.event)
          check(agrees(n,sent,q.proved),"Terminal view in SQLite contradicts the earlier write proof");
      }
    }
  }
}

export async function terminalAmounts(compiler,file,e,out) {
  const digest=e.currentExecutions?.program?.digest;
  try {
    const pairs=contexts(e,digest);
    if (!pairs.length) return;
    const plan=inductionPlan(compiler,file,digest,{views:true});
    const p=await enforcedProgram(compiler,file);
    freshReplyStates(plan,p);
    checkEffects(plan);
    replyInventory(plan,p);
    const m=p.machine;
    requireThat(complete(plan) && !m.source.task &&
      Object.values(m.source.states).every(s=>!s.defer.length) &&
      plan.handlers.every(h=>h.ambient && !h.ambient.bind && !h.ambient.cancel && !h.openGuard),
      "Need a matching checked standalone view");
    const certificates=viewBasis(e,out);
    checkViewBasis(plan,e.currentInduction);
    const checks=[],gaps=[];
    const groups=[...Map.groupBy(pairs,key).values()];
    for (const group of groups.slice(0,max)) {
      const [{operation,tag}]=group;
      try {
        const result=terminalProof(plan,p,operation,tag,group);
        if (!result) continue;
        const {script,...record}=result;
        audit(record,group);
        if (out) {
          record.proof.file=fileName(checks.length);
          writeFileSync(join(out,record.proof.file),script,{flag:"wx"});
        }
        checks.push(record);
      } catch (error) {
        if (error instanceof RequestMismatch || error instanceof CoverageError) throw error;
        gaps.push(operation+" to "+tag+" · "+error.message.slice(0,140));
      }
    }
    if (groups.length>max) gaps.push("Terminal comparison limit");
    const report={status:checks.length?"analyzed":"open",digest,checks,gaps,
      certificates,receipts:seal(pairs),
      scope:"Fresh instance. Successful terminal commits and reads. All paths into each named state. Examples use simulated services. No progress or recipient guarantee."};
    return {...report,evidence:stamp(report)};
  } catch (error) {
    const failed=error instanceof RequestMismatch || error instanceof CoverageError;
    return {digest,status:failed?"disagreement":"unverified",error:error.message.slice(0,180)};
  }
}

export function checkedAmounts(e,out) {
  const r=e.terminalAmounts;
  try {
    if (r?.status!=="analyzed" || r.evidence!==stamp(r) || !r.checks.length || r.checks.length>max) return [];
    const pairs=contexts(e,r.digest),groups=Map.groupBy(pairs,key);
    if (!pairs.length || r.receipts!==seal(pairs) || r.certificates!==viewBasis(e,out)) return [];
    for (const [i,result] of r.checks.entries()) {
      const proof=result.proof;
      if (out && (proof.file!==fileName(i) || hash(readFileSync(join(out,proof.file)))!==proof.digest)) return [];
      audit(result,groups.get(key(result)));
      groups.delete(key(result));
    }
    return r.checks;
  } catch {return [];}
}

import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {callerPair,checkedPair} from "./caller-amount-proof.mjs";
import {auditPair,pairRuns} from "./caller-amount-runs.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {numeric} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {change} from "./receipt-run.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const limit=4;
const filename=i=>"caller-amounts-"+i+".smt2";
const number=x=>Number.isSafeInteger(x) || !!(x && typeof x==="object" && Object.values(x).some(number));

// Only the inventory of questions depends on the existing event examples.
// Every issuing decision and every earlier handled event enters the proof.
function select(e,digest) {
  const f=e.currentInduction;
  const x=e.currentExecutions;
  if (!digest || x && (x.status!=="sampled" || x.program.ignoredEnforcements || x.program.digest!==digest) ||
      f?.status!=="proved" || f.digest!==digest || f.assignments?.open!==0 ||
      f.assignments.unlisted!==0 || !Number.isInteger(f.guards?.checked) ||
      f.guards.checked!==f.guards.branches) return [];
  return checkedRules(e.eventRules,digest,{direct:true}).flatMap(r=>r.examples.filter(x=>
    x.request && !x.request.readonly && number(x.request.payload) && x.inputs.length===3 &&
    x.inputs.slice(1).every(i=>i.event.kind===r.event && !i.event.timerId && number(i.event.payload))));
}

function source(e,examples,out) {
  const f=e.currentInduction;
  const refs=[f.guards,f.assignments];
  if (out) for (const [i,name] of ["guards","assignments"].entries()) {
    const file="source-"+name+".smt2",proof=refs[i].proof;
    if (proof?.digest) requireThat(proof.file===file && hash(readFileSync(join(out,file)))===proof.digest,
      "Changed caller source checks");
  }
  return hash(JSON.stringify([refs,examples]));
}

function validate(q,examples) {
  const {before,after,input}=q.runs;
  requireThat(checkedPair(q) && q.rows.some(r=>r.min || r.max) &&
    examples.some(x=>same(before.inputs,x.inputs) && same(before.request,x.request)),"Unmatched caller proof");
  auditPair(q,before);
  if (!after) return;
  const [start,initial,extra,last]=after.inputs;
  const field=change(initial.event.payload,extra.event.payload,true);
  requireThat(after.inputs.length===4 && same(before.inputs,[start,initial,last]) &&
    initial.atMs===extra.atMs && extra.event.eventId && initial.event.eventId!==extra.event.eventId &&
    field?.path.join(".")===wire(input).slice(6) && q.rows.some(r=>r.input===input && (r.min || r.max)),
    "Different inserted caller input");
  auditPair(q,after);
}

export async function callerAmounts(compiler,file,e,out) {
  const digest=e.currentInduction?.digest;
  try {
    const examples=select(e,digest);
    if (!examples.length) return;
    const plan=inductionPlan(compiler,file,digest),p=await enforcedProgram(compiler,file);
    freshReplyStates(plan,p);
    for (const k of ["guards","assignments"]) {
      const a=plan[k].proof,b=e.currentInduction[k].proof;
      requireThat(a?.digest===b?.digest && same(a?.expected,b?.expected),"Different caller "+k+" translation");
    }
    const m=p.machine;
    if (m.local || m.keyedReplies?.size || m.source.task ||
      Object.values(m.source.states).some(s=>s.defer.length)) return;
    const checks=[],gaps=[];
    const queued=plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends));
    let attempts=0;
    for (const operation of new Set(examples.map(x=>x.request.kind))) {
      const site=queued.find(s=>s.operation===operation);
      if (!site) continue;
      for (const [sent,type] of Object.entries(site.shape)) if (numeric(type) && !sent.includes("#")) {
        if (++attempts>limit) break;
        const result=callerPair(plan,operation,sent);
        if (!result) continue;
        const {script,...q}=result;
        const runs=await pairRuns(p,q,examples);
        if (!runs) continue;
        q.runs=runs;
        validate(q,examples);
        if (out) {
          q.proof.file=filename(checks.length);
          writeFileSync(join(out,q.proof.file),script,{flag:"wx"});
        }
        checks.push(q);
      }
    }
    if (attempts>limit) gaps.push("Caller comparison limit");
    if (!checks.length) return {digest,status:"open",gaps,attempts};
    const report={digest,status:"analyzed",source:source(e,examples,out),checks,gaps,
      scope:"Fresh successful decisions through each queue. First or previous matching handled event and current event. No identity, delivery or progress guarantee."};
    return {...report,evidence:stamp(report)};
  } catch (error) {
    const failed=error instanceof CoverageError || error instanceof RequestMismatch;
    return {digest,status:failed?"disagreement":"unverified",error:error.message.slice(0,180)};
  }
}

export function checkedCallerAmounts(e,out) {
  const r=e.callerAmounts;
  try {
    if (r?.status!=="analyzed" || r.evidence!==stamp(r) || !r.checks.length || r.checks.length>limit) return [];
    const examples=select(e,r.digest);
    if (!examples.length || r.source!==source(e,examples,out)) return [];
    for (const [i,q] of r.checks.entries()) {
      if (out && (q.proof.file!==filename(i) || hash(readFileSync(join(out,q.proof.file)))!==q.proof.digest)) return [];
      validate(q,examples);
    }
    return r.checks;
  } catch {return [];}
}

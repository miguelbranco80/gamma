// Extend a previously proved immediate answer. A missing event witness,
// an incomplete source inventory or an ambiguous read leaves it open.
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkedScript,checkViewBasis} from "./receipt-evidence.mjs";
import {question} from "./receipt-equation.mjs";
import {guidedConditions} from "./receipt-intervention-conditions.mjs";
import {callerDuringRead,displayChange,interventionAnswers,proveIntervention} from "./receipt-intervention-proof.mjs";
import {checkInterventionRuns,holdsOn,inserted,interventionProposal,interventionRuns,result} from "./receipt-intervention-run.mjs";
import {checkedAlternative,replayIntervention,seekIntervention} from "./receipt-intervention-search.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {change} from "./receipt-run.mjs";
import {checkedReceiptViews,confirmViews,visible} from "./receipt-views.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const limit=4;
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const failed=error=>error instanceof RequestMismatch || error instanceof CoverageError;
const samples=(e,q)=>(q.loss.endsWith("::TimedOut")?e.receiptPaths:e.reopenedReceipts)?.samples??[];
export const anchor=(e,q)=>samples(e,q).find(s=>same(question(s),q));

function publicTarget(plan,fields,runs,{tests,witness}) {
  if (!tests.length) return;
  for (const {path} of fields) {
    const at=run=>visible({views:result(run)},path);
    const target={path,before:at(runs.direct),after:at(runs.edits[witness])};
    if (displayChange(plan,fields,target)) return target;
  }
}

export function confirmIntervention(s,row,fields) {
  const {runs,event,proposal,answer}=row,original=s;
  if (row.search?.status==="replayed") {
    s=checkedAlternative(s,row.q,row.search.sample);
    check(proposal.witness!==undefined,"Solver proposal needs a changed committed view");
  }
  checkInterventionRuns(s,event,runs);
  const display=run=>fields.map(({path})=>visible({views:result(run)},path));
  const direct=display(runs.direct);
  const pairs=runs.edits.map(run=>({direct,lookup:display(run)}));
  confirmViews(answer,pairs);
  const {witness,tests,target}=proposal;
  const changed=x=>!same(result(x),result(runs.lookup));
  check(witness===undefined?!runs.edits.some(changed):changed(runs.edits[witness]),
    "The proposed display change has no witness");
  const at=run=>visible({views:result(run)},target.path);
  if (target) check(tests.length && at(runs.direct)===target.before && target.before!==target.after &&
    at(runs.edits[witness])===target.after,"The example does not show those public values");
  for (const fact of tests) {
    const x=runs.edits[witness],y=runs.edits[fact.control];
    if (fact.field && fact.control===undefined) {
      check(row.search?.status==="replayed" && holdsOn(s,x,fact) && !holdsOn(original,x,fact),
        "Missing contrast with the original start or receipt");
      continue;
    }
    const a=inserted(x).input,b=inserted(y).input;
    const difference=change(a.event.payload,b.event.payload,true);
    const one=typeof fact.later==="boolean"?same(a.event,b.event):
      a.atMs===b.atMs && difference && ["input",...difference.path].join(".")===wire(fact.key??fact.field);
    check(!changed(y) && one && holdsOn(s,x,fact) && !holdsOn(s,y,fact),
      "The control must change just one caller field or its clock");
  }
  for (const x of runs.edits) {
    const holds=(answer.needed??[]).every(f=>holdsOn(s,x,f));
    if (changed(x)) check(holds,"SQLite contradicts a necessary condition for a display change");
    if (answer.forced) check(same(answer.forced,target) && (!holds || at(x)===target.after),
      "SQLite contradicts the proved display value");
  }
}

export async function receiptInterventions(compiler,file,e,dir) {
  if (e.receiptViews?.status!=="analyzed") return;
  const digest=e.currentInduction?.digest;
  try {
    const prior=checkedReceiptViews(e,dir);
    requireThat(prior.length,"Need checked immediate receipt comparisons");
    const equal=prior.filter(x=>x.all==="equal");
    if (!equal.length) return;
    const plan=inductionPlan(compiler,file,digest,{views:true});
    checkViewBasis(plan,e.currentInduction);
    const jobs=equal.flatMap(({q})=>plan.handlers.filter(h=>h.from===q.checking && plan.callers.includes(h.event))
      .map(({event})=>({q,event})));
    if (!jobs.length) return;
    const p=await enforcedProgram(compiler,file),fresh=await enforcedProgram(compiler,file,p);
    requireThat(p.info.digest===digest,"Changed program for the caller comparison");
    const {fields}=e.receiptViews,rows=[],gaps=[];
    for (const [i,{q,event}] of jobs.entries()) {
      if (i>=limit) {gaps.push({q,event,error:"Intervention limit"});continue;}
      try {
        const h=callerDuringRead(p,plan,q,event),s=anchor(e,q);
        requireThat(s,"Missing matched histories");
        let runs=await interventionRuns(plan,p,fresh,h,s);
        let proposal=interventionProposal(h,s,runs),search;
        // Keep the original evidence if the extra search cannot propose
        // or execute a better example. Never hide a replay discrepancy.
        if (proposal.witness===undefined) {
          try {
            const candidate=seekIntervention(p,plan,q,h,fields,s,runs);
            const trial=candidate && await replayIntervention(plan,p,fresh,h,q,s,candidate);
            if (trial) {
              proposal=interventionProposal(h,trial.sample,trial.runs,trial.preferred);
              runs=trial.runs;
              search={status:"replayed",sample:trial.sample};
            } else search={status:candidate?"rejected":"unreached"};
          } catch (error) {
            if (failed(error)) throw error;
            search={status:"open",reason:error.message.slice(0,140)};
          }
        }
        if (search?.sample) {
          try {proposal=guidedConditions(p,plan,q,h,fields,s,search.sample,runs,proposal);}
          catch (error) {
            if (failed(error)) throw error;
            search.conditions=error.message.slice(0,140);
          }
        }
        const target=publicTarget(plan,fields,runs,proposal);
        if (target) proposal.target=target;
        const finding=proveIntervention(p,plan,q,event,fields,proposal,dir,i);
        const {proof,...answer}=finding;
        const row={index:i,q,event,proposal,answer,runs,proof,...search && {search}};
        confirmIntervention(s,row,fields);
        rows.push(row);
      } catch (error) {
        if (failed(error)) throw error;
        gaps.push({q,event,error:error.message.slice(0,180)});
      }
    }
    const r={status:rows.length?"analyzed":"open",digest,prior:e.receiptViews.evidence,rows,gaps,
      scope:"Same saved state, immutable arguments and receipt. Exactly one handled caller stay between loss and read. "+
        "Both paths commit and return public views. Independent clocks. No other intervening decision."};
    return {...r,evidence:stamp(r)};
  } catch (error) {
    return {status:failed(error)?"disagreement":"unverified",digest,error:error.message.slice(0,180)};
  }
}

export function checkedInterventions(e,dir) {
  const r=e.receiptInterventions;
  try {
    if (r?.status!=="analyzed" || r.evidence!==stamp(r) || r.digest!==e.currentInduction.digest ||
        r.prior!==e.receiptViews.evidence || !r.rows.length || r.rows.length>limit) return [];
    const prior=checkedReceiptViews(e,dir),fields=e.receiptViews.fields;
    for (const row of r.rows) {
      const {q,index,proof,proposal,answer}=row;
      if (!prior.some(x=>same(x.q,q) && x.all==="equal") ||
          !checkedScript(proof,"receipt-intervention-"+index,dir) ||
          !same(answer,interventionAnswers(fields,proposal,proof.expected))) return [];
      confirmIntervention(anchor(e,q),row,fields);
    }
    return r.rows;
  } catch {return [];}
}

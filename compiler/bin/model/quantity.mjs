import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {quantityProposals} from "./quantity-proposals.mjs";
import {findQuantity,limits} from "./quantity-proof.mjs";
import {auditComparison,compareQuantities,observation} from "./quantity-runs.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const key=({state,event,line,to,field})=>JSON.stringify([state,event,line,to,field]);

// Empty on unsupported decisions, including local task dispatch. A
// suggestion may fail. A disagreement with a runtime example cannot.
export async function quantities(compiler,file,digest,e,out) {
  const rows=[], gaps=new Set(), found=new Set(), explored={proposals:0,stores:0,decisions:0};
  const report={digest,limits,explored,rows,
    scope:"Largest positive integer under the listed constraints, on this handled reply. Applies to successful decisions on valid inputs, before any buffered events run.",
    assumptions:"Checked scalar projection and Z3. Examples start in fresh SQLite with simulated replies. No claim about physical inventory or other decisions."};
  try {
    const candidates=checkedRemoteRules(e.remoteRules,digest).flatMap(r=>
      [...quantityProposals(r)].map(proposal=>({r,proposal})));
    if (!candidates.length) return;
    const plan=inductionPlan(compiler,file,digest);
    const p=await enforcedProgram(compiler,file);
    requireThat(!p.machine.local && p.info.digest===digest,"Changed quantity build or local task");
    let fresh;
    for (const {r,proposal} of candidates) {
      if (found.has(key(proposal))) continue;
      if (explored.proposals>=limits.proposals || rows.length>=limits.results) {
        gaps.add("Quantity budget");
        break;
      }
      explored.proposals++;
      try {
        const result=findQuantity(plan,proposal);
        if (!result) {gaps.add("No exact quantity for "+proposal.field);continue;}
        const {claim,script,proof}=result;
        const positive=r.examples.filter(x=>observation(claim,x).quantity!==null);
        requireThat(positive.length && positive.length<r.examples.length,"Need both outcomes in SQLite");
        const h=plan.handlers.find(h=>h.from===claim.state && h.event===claim.event);
        fresh??=await enforcedProgram(compiler,file,p);
        const trials=await compareQuantities(p,fresh,h,claim,positive[0],explored);
        if (out) {
          proof.file="quantity-"+(rows.length+1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        rows.push({claim,proof,reply:r.proof.digest,trials});
        found.add(key(claim));
      } catch (err) {
        if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
        gaps.add(err.message.slice(0,160));
      }
    }
    report.status=rows.length?"proved":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedQuantities(e,digest) {
  const report=e.quantities;
  try {
    if (!digest || report?.digest!==digest || report.status!=="proved" || report.evidence!==stamp(report)) return [];
    const rules=checkedRemoteRules(e.remoteRules,digest);
    for (const {claim,proof,reply,trials} of report.rows) {
      const rule=rules.find(r=>r.state===claim.state && r.event===claim.event);
      if (!rule || rule.proof.digest!==reply || !proof.digest || !same(proof.expected,["sat","sat","unsat","unsat"])) return [];
      const actual=rule.examples.filter(x=>observation(claim,x).quantity!==null);
      if (!actual.length || actual.length===rule.examples.length) return [];
      for (const t of trials) auditComparison(claim,t);
    }
    return report.rows;
  } catch {return [];}
}

import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {bounds,corrections} from "./correction-history.mjs";
import {auditCorrection} from "./correction-observations.mjs";
import {proveCorrection,checkCorrection} from "./correction-proof.mjs";
import {comparisonRuns,correctionRuns} from "./correction-runs.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";

const stamp=({evidence,...data})=>hash(JSON.stringify(data));
const label=key=>"; correction evidence "+key+"\n";
const filename=i=>"correction-"+(i+1)+".smt2";
const bind=(source,q)=>hash(JSON.stringify([source,q.claim,q.proof.expected,q.trials,q.contrasts]));

function eligible(e,digest) {
  const f=e.currentInduction,x=e.currentExecutions;
  return digest && x?.status==="sampled" && x.program.digest===digest && !x.program.ignoredEnforcements &&
    f?.status==="proved" && f.digest===digest && f.assignments?.open===0 && f.assignments.unlisted===0 &&
    Number.isInteger(f.guards?.checked) && f.guards.checked===f.guards.branches &&
    f.requests.some(r=>r.kind==="write") && f.requests.some(r=>r.kind==="read") &&
    e.remoteRules?.rows?.some(r=>r.mode==="read" && r.requests?.some(n=>n>0));
}

function source(f,out) {
  for (const name of ["guards","assignments"]) {
    const file="source-"+name+".smt2",p=f[name].proof;
    if (p?.digest && out) requireThat(p.file===file && hash(readFileSync(join(out,file)))===p.digest,
      "Changed source "+name+" for correction");
  }
  return hash(JSON.stringify([f.digest,f.guards,f.assignments]));
}

// A partial result must still say something about the queued number.
// Avoid selecting a launch field on the strength of a weak bound alone.
function supported(row,choices) {
  return row.possible && row.unique && (row.sources.length>0 || choices===1 && row.relations.length===1 &&
    Object.entries(row.relations[0]).some(([key,proved])=>key!=="field" && proved===true));
}

function validate(q) {
  const {rows}=q.claim,[first,...answers]=q.trials;
  requireThat(supported(rows[0],1) && checkCorrection(q) &&
    q.contrasts.length<=8 && q.contrasts.every(t=>rows[0].relations.length===1 && t.calls.length===1) &&
    first.requests.length===2 && first.calls.length===1 && answers.length<=6 && answers.every(t=>t.calls.length===2 &&
      same(t.commits.slice(0,-1),first.commits)),"Inconsistent correction results");
  for (const t of [...q.trials,...q.contrasts])
    requireThat(same(t.observed,auditCorrection(q.claim,t)),"Changed correction example");
}

export async function reviewCorrections(compiler,file,e,out) {
  const f=e.currentInduction,digest=f?.digest;
  const stats={paths:0,assignments:0,stores:0,proofs:0},checks=[],gaps=new Set();
  try {
    if (!eligible(e,digest)) return;
    const plan=inductionPlan(compiler,file,digest);
    if (!plan.callers.length || !plan.callers.some(k=>plan.handlers.some(h=>h.event===k))) return;
    const p=await enforcedProgram(compiler,file);
    if (p.machine.local || p.machine.keyedReplies?.size || p.machine.source.task ||
        Object.values(p.machine.source.states).some(s=>s.defer.length)) return;
    freshReplyStates(plan,p);
    const topics=corrections(plan,p);
    if (!topics.length) return;
    for (const k of ["guards","assignments"]) {
      const a=plan[k].proof,b=f[k].proof;
      requireThat(a?.digest===b?.digest && same(a?.expected,b?.expected),"Changed correction "+k);
    }
    const basis=source(f,out);
    const ready=[];
    let fresh;
    outer:for (const topic of topics) for (const choice of topic.choices) {
      if (stats.proofs>=bounds.proofs || stats.stores>=bounds.stores || stats.paths>=bounds.paths) {
        gaps.add("Correction search limit");
        break outer;
      }
      stats.proofs++;
      const {script,...q}=proveCorrection(plan,p,topic,choice);
      const [order]=q.claim.rows;
      if (!supported(order,topic.choices.length)) continue;
      fresh??=await enforcedProgram(compiler,file,p);
      q.trials=await correctionRuns(plan,fresh,q.claim,stats);
      if (!q.trials) {gaps.add("No matching dispatch with distinct values");continue;}
      ready.push({script,q});
    }
    // Extra comparisons get the remaining budget after original runs.
    for (const {script,q} of ready) {
      q.contrasts=[];
      try {
        q.contrasts=await comparisonRuns(plan,fresh,q.claim,q.trials[0],stats);
      } catch (err) {
        if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
        gaps.add("Additional comparisons incomplete: "+err.message.slice(0,120));
      }
      validate(q);
      q.proof.basis=bind(basis,q);
      const archived=label(q.proof.basis)+script;
      q.proof.digest=hash(archived);
      if (out) {
        q.proof.file=filename(checks.length);
        writeFileSync(join(out,q.proof.file),archived,{flag:"wx"});
      }
      checks.push(q);
    }
    if (stats.contrastQueries>=bounds.questions || stats.paths>=bounds.paths ||
        stats.assignments>=bounds.assignments || stats.stores>=bounds.stores) gaps.add("Correction search limit");
    const report={status:checks.length?"analyzed":"open",digest,source:basis,checks,stats,bounds,gaps:[...gaps],
      scope:"Fresh committed handlers. Each history starts at the launch number and changes at matching handled inputs. Exact means necessary and sufficient on the named handlers. Possibility in the projection does not imply reachability. A false comparison flag means unproved. Only validated executions supply examples.",
      limits:"Trust the source projection, SQLite runner and solver. Simulated clocks and replies. No requirement, delivered value, upgrade or progress guarantee."};
    return {...report,evidence:stamp(report)};
  } catch (err) {
    const disagreement=err instanceof CoverageError || err instanceof RequestMismatch;
    return {digest,status:disagreement?"disagreement":"unverified",error:err.message.slice(0,200)};
  }
}

export function checkedCorrections(e,out) {
  const r=e.corrections;
  try {
    if (r?.status!=="analyzed" || !eligible(e,r.digest) || r.evidence!==stamp(r) ||
        !r.checks.length || r.checks.length>bounds.proofs || r.source!==source(e.currentInduction,out)) return [];
    for (const [i,q] of r.checks.entries()) {
      if (q.proof.basis!==bind(r.source,q)) return [];
      if (out) {
        const file=filename(i);
        if (q.proof.file!==file) return [];
        const script=readFileSync(join(out,file),"utf8");
        if (!script.startsWith(label(q.proof.basis)) || hash(script)!==q.proof.digest) return [];
      }
      validate(q);
    }
    return r.checks;
  } catch {return [];}
}

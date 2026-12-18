// Local success conditions, separate from reachability or a CI verdict.
// The interesting case is an opening state with at least one selectable
// exit and no way to commit any exit, even with arbitrary delivery.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {example,openingMachine} from "./blocked-exit-evidence.mjs";
import {exitQuery} from "./blocked-exit-query.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const bounds={bytes:4<<20};
function classify(answers) {
  if (same(answers,["sat","unsat","sat","unsat","sat"])) return "blocked";
  if (answers.every(x=>x==="unsat")) return "inactive";
  return "open";
}

export async function blockedExits(compiler,file,digest,out) {
  const report={status:"unverified",digest,
    scope:"Can any decision leave the opening state after a fresh launch? Includes every incoming route and arbitrary validated deliveries. Trusts the typed source, lowering, generated code, scalar semantics and Z3.",
    limits:"A real SQLite opening and separate hypothetical generated steps. An enabled symbolic branch need never run. An open exit need not work. No upgrade, adapter, delivery or fairness guarantee."};
  try {
    const plan=inductionPlan(compiler,file,digest,{keepGuardSource:true,keepAssignmentSource:true});
    report.digest=plan.digest;
    const init=plan.handlers.filter(h=>h.from===null);
    requireThat(init.length===1 && init[0].routes.length===1,"Expected one opening route");
    const state=init[0].routes[0].to;
    const {script,preamble,exits,residues}=exitQuery(plan,state,bounds.bytes);
    const expected=solve(script,bounds).split("\n");
    requireThat(expected.length===5*exits.length && expected.every(x=>x==="sat" || x==="unsat"),
      "Incomplete exit answers");
    const rows=exits.map(({row},i)=>({...row,status:classify(expected.slice(5*i,5*i+5))}));
    const proof={digest:hash(script),expected};
    if (out) {
      proof.file="opening-exits.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    Object.assign(report,{state,rows,proof});
    if (rows.some(r=>r.status==="blocked") && rows.every(r=>r.status!=="open")) {
      const m=await openingMachine(compiler,file,plan,state);
      const observations=[];
      for (const [i,row] of rows.entries()) if (row.status==="blocked")
        observations.push({index:i,...example(m,exits[i],preamble,bounds)});
      report.observations=observations;
      report.closed={state,claim:"After a fresh launch in "+state+", no successful decision can leave "+state+"."};
      if (residues.length) report.closed.residues=residues;
      report.evidence=stamp(report);
    }
    report.status="analyzed";
  } catch (e) {
    if (e instanceof CoverageError) throw e;
    report.error=e.message.slice(0,200);
  }
  return report;
}

function stamp({digest,state,rows,proof,observations,closed}) {
  return hash(JSON.stringify([digest,state,rows,proof,observations,closed]));
}

// Check labels against both solver answers, the exact build and every
// observed exit. This guards against a stale or partial report. The solver
// certificate and its trusted translations remain the basis for the result.
export function checkedClosure(report,digest) {
  if (!digest || report?.status!=="analyzed" || report.digest!==digest ||
      !report.closed || report.evidence!==stamp(report)) return;
  const {state,rows,proof,observations}=report;
  if (!Array.isArray(rows) || !rows.length || rows.length>16 || state!==report.closed.state ||
      !Array.isArray(observations) || !observations.length ||
      proof?.expected?.length!==rows.length*5 || !/^[a-f0-9]{64}$/.test(proof.digest)) return;
  const {residues}=report.closed;
  if (residues && (!Array.isArray(residues) || !residues.length || residues.length>4 ||
      residues.some(r=>!Number.isSafeInteger(r.modulus) || r.modulus<=1 ||
        !Number.isSafeInteger(r.remainder) || r.remainder<0 || r.remainder>=r.modulus ||
        !/^saved(\.|$)/.test(r.field) || r.start && !r.start.startsWith("start.")))) return;
  const active=[];
  for (const [i,row] of rows.entries()) {
    if (row.from!==state || row.to===state ||
        classify(proof.expected.slice(5*i,5*i+5))!==row.status) return;
    if (row.status==="inactive") continue;
    const o=observations[active.length];
    if (row.status!=="blocked" || o?.index!==i || o.launch?.state?.tag!==state ||
        o.synthetic?.state?.tag!==state || o.synthetic.event?.kind!==row.event ||
        !["ArithmeticError","RefinementError"].includes(o.synthetic.name)) return;
    active.push(row);
  }
  if (active.length===observations.length) return {state,active};
}

export async function checkOpening(compiler,file,facts,out) {
  if (facts?.status!=="proved" || !facts.digest ||
      !facts.evaluation?.sites?.some(s=>s.from && ["open","unsupported"].includes(s.status))) return;
  return blockedExits(compiler,file,facts.digest,out);
}

export function blockedExitLines(e) {
  if (e.currentInduction?.status!=="proved") return [];
  const report=e.openingExits;
  const closed=checkedClosure(report,e.currentInduction.digest);
  if (!closed) return [];
  const {state,active}=closed;
  const routes=active.length===1?"the "+active[0].event+" exit at line "+active[0].line:
    "any of the "+active.length+" exit branches";
  const title="After a fresh launch in "+state+", no successful decision can leave "+state+".";
  const reason="The required checks cannot all pass on "+routes+".";
  if (report.closed.residues?.length===1) {
    const [{field,start,modulus,remainder}]=report.closed.residues;
    const subject=field==="saved"?"The saved value":state+field.slice("saved".length);
    const phase=subject+(start?" − "+start:"")+" stays "+
      (remainder?remainder+" plus ":"")+"a multiple of "+modulus+".";
    if (phase.length+reason.length+1<=126) return [title,phase+" "+reason];
  }
  return [title,reason];
}

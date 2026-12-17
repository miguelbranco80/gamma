// Numeric declaration checks for complete launch arguments and ordinary
// caller payloads. The proof has no premise about a handler, clock or state.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkType,mismatch,projection,validationBuild} from "./input-range-checks.mjs";
import {inputInventory,replayInput} from "./input-range-schema.mjs";
import {allowed} from "./launch-intervals.mjs";
import {intervalSolver,limits,proveIntervals} from "./launch-interval-proof.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...body})=>hash(JSON.stringify(body));
const message=e=>e.message.slice(0,180);

function totals(callers,rows) {
  const proved=rows.filter(r=>r.status==="proved").length;
  const launch=rows.filter(r=>r.event===null).length;
  return {channels:1+callers.length,callers:callers.length,numericChannels:new Set(rows.map(r=>r.event)).size,
    fields:rows.length,launch,callerFields:rows.length-launch,conditional:rows.filter(r=>r.conditional).length,
    refined:rows.filter(r=>r.assertion).length,proved,open:rows.length-proved};
}

// One theorem per declaration. It earns credit for an occurrence only
// after an independent check of that entire wire path on a valid tuple.
function proofs(plan,jobs,bindings,report,out) {
  const run=intervalSolver(report.explored), proved=new Map();
  const groups=Map.groupBy(jobs.filter(j=>!j.row.reason),j=>j.q);
  let index=0;
  for (const [q,sites] of groups) {
    const {name:type,base}=q, {assertion}=sites[0].row;
    try {
      requireThat(++index<=limits.types,"Input type limit");
      requireThat(q.smt,q.reason??"Missing input predicate");
      mismatch(sites.every(s=>s.row.assertion===assertion),"Inconsistent assertion for "+type);
      const {script,intervals,proof}=proveIntervals(run,"; Input validation for "+plan.digest+" · "+type+"\n"+q.smt);
      const checks=assertion && checkType(bindings,assertion,intervals,"input");
      if (!assertion) {
        const min=["Int","Instant"].includes(base)?Number.MIN_SAFE_INTEGER:0;
        mismatch(same(intervals,[[min,Number.MAX_SAFE_INTEGER]]),"Different primitive domain for "+type);
      }
      if (out) {
        proof.file="input-ranges-"+index+".smt2";
        writeFileSync(join(out,proof.file),script,{flag:"wx"});
      }
      const declaration={type,base,intervals,proof,...checks && {assertion,checks}};
      report.declarations.push(declaration);
      proved.set(q,declaration);
    } catch (e) {
      if (e instanceof RequestMismatch) throw e;
      for (const {row} of sites) row.reason=message(e);
    }
  }
  return proved;
}

export async function inputRanges(compiler,file,digest,out) {
  const report={status:"unverified",digest,limits,explored:{calls:0,sampleTraps:0},declarations:[],
    scope:"Integer validation on complete launch arguments and declared caller events. Other fields must be valid. A marked payload is checked only when that arm is selected. A predicate failure or trap denies admission.",
    assumptions:"Trusts checked declarations, generated validators and Z3. Excludes alarms, replies, dispatch checks, handlers, storage and commit. Instant and Duration here are input values."};
  try {
    const plan=projection(compiler,file,digest,true);
    report.digest=plan.digest;
    const {p,fresh,machine}=await validationBuild(compiler,file,plan.digest,"input");
    const {jobs,callers}=inputInventory(p,plan.checks);
    const proved=proofs(plan,jobs,fresh.bindings,report,out);
    const integers=report.declarations.flatMap(r=>r.intervals.flat());
    const hints={integers:[...integers,...p.hints.integers],strings:[...plan.strings,...p.hints.strings]};
    const sample={...p,hints,onSampleTrap(){report.explored.sampleTraps++;}};
    for (const job of jobs) {
      const {row,q}=job;
      if (row.reason) continue;
      try {
        const {intervals,proof}=proved.get(q);
        const replay=replayInput(sample,machine.protocol,job,intervals);
        Object.assign(row,{status:"proved",intervals,proof:proof.digest,...replay});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=message(e);
      }
    }
    const rows=jobs.map(j=>j.row);
    Object.assign(report,{status:"analyzed",callers,rows,totals:totals(callers,rows)});
    report.evidence=stamp(report);
  } catch (e) {
    if (e instanceof RequestMismatch) report.status="disagreement";
    report.error=message(e);
  }
  return report;
}

export function checkedInputRanges(r,digest) {
  if (!digest || r?.status!=="analyzed" || r.digest!==digest || r.evidence!==stamp(r) ||
    !same(r.totals,totals(r.callers,r.rows))) return;
  const proofs=new Map(r.declarations.map(d=>[d.proof.digest,d]));
  if (proofs.size!==r.declarations.length || new Set(r.rows.map(s=>s.wire)).size!==r.rows.length) return;
  for (const row of r.rows) {
    if (row.status==="open" && row.reason) continue;
    const d=proofs.get(row.proof);
    if (row.status!=="proved" || !d || d.type!==row.type || d.base!==row.base ||
      d.assertion!==row.assertion || !same(d.intervals,row.intervals) || !row.example || !row.probes?.length ||
      !same(d.proof.expected,["sat","unsat","unsat"])) return;
  }
  return r;
}

export function inputRangeLines(report,digest) {
  if (!digest || report?.digest!==digest) return [];
  if (report.status==="unverified") return ["Integer input checks unavailable · "+report.error];
  const r=checkedInputRanges(report,digest);
  if (!r?.rows.length) return [];
  const {fields,proved,callers,conditional}=r.totals;
  return [
    "Integer inputs · "+proved+" of "+fields+" fields checked across launch and "+callers+
      " caller "+(callers===1?"event":"events")+". Other inputs must be valid.",
    ...conditional?["  A # path applies only when that payload is present."]:[],
    ...r.rows.map(x=>"  "+x.field+(x.status==="proved" ?
      " accepts "+allowed(x.intervals)+"." : " left open · "+x.reason)),
  ];
}

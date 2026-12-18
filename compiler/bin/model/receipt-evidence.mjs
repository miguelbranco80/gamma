// The public proof and the numeric proof depend on the same checked
// projection and the same observations of both delivery routes.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {hash,requireThat,same} from "./load.mjs";
import {observedLoss} from "./receipt-actions.mjs";

const certificates=[["guards","source-guards"],["assignments","source-assignments"],["viewProjection","source-views"]];

export function checkedScript(proof,name,dir) {
  return proof?.digest && (!dir || (proof.file===name+".smt2" &&
    hash(readFileSync(join(dir,proof.file)))===proof.digest));
}

export function viewBasis(e,dir) {
  const f=e.currentInduction,x=e.currentExecutions;
  requireThat(f?.status==="proved" && f.digest && x?.status==="sampled" &&
    !x.program.ignoredEnforcements && f.digest===x.program.digest && !f.gaps.length &&
    f.guards.branches===f.guards.checked && !f.assignments.open && !f.assignments.unlisted &&
    !f.viewProjection.open && !f.viewProjection.noResult && f.viewProjection.checked>0 &&
    f.viewProjection.checked+f.viewProjection.infeasible===f.viewProjection.pairs &&
    checkedScript(f.proof,"induction",dir),"Need full decision and display checks for the same build");
  for (const [key,name] of certificates) {
    const x=f[key];
    if (x.proof || x.checked) requireThat(checkedScript(x.proof,name,dir),"Missing "+name+" check");
  }
  for (const [key,proof] of Object.entries(f.viewProjection.alternate??{}))
    requireThat(["guards","assignments"].includes(key) &&
      checkedScript(proof,"view-source-"+key,dir),"Missing alternate "+key+" check");
  return hash(JSON.stringify([f.digest,f.proof,...certificates.map(([k])=>f[k])]));
}

export function checkViewBasis(plan,f) {
  for (const [key] of certificates) {
    const prior=f.viewProjection.alternate?.[key]??f[key].proof;
    requireThat(plan[key].proof?.digest===prior?.digest &&
      same(plan[key].proof?.expected,prior?.expected),"Different source checks for "+key);
  }
}

function settled(c,step,input,ending) {
  return step?.phase==="Step" && !step.ignored && !step.deferred && step.state===ending.tag &&
    step.event===input.event.kind && step.atMs===input.atMs && input.atMs===c.atMs &&
    same(step.input.event,input.event) && input.event.kind.startsWith(c.kind+"::") &&
    input.event.attemptId===c.attemptId && input.event.claimGen===c.claimGen;
}

export function matchedReceipt({write,start},pair,loss) {
  const a=pair.direct.history,c=pair.recovered.history,b=c.read;
  requireThat(same(start.calls.at(-1),write) && write.boot===1 && write.claimGen===1 && !write.readonly &&
    observedLoss(write,c,loss) && c.steps.length===2 && c.inputs.length===2 &&
    c.readStatus==="Settled" && b.readonly && b.boot===1+c.reboots.length && b.atMs===c.inputs[0].atMs &&
    a.steps.length===1 && a.inputs.length===1 && !a.reboots.length && a.writeStatus==="Settled" &&
    same(a.records,c.records) && settled(write,a.steps[0],a.inputs[0],pair.direct.ending) &&
    settled(b,c.steps[1],c.inputs[1],pair.recovered.ending) &&
    same(a.inputs[0].event.payload,c.inputs[1].event.payload),"Incomplete matched receipt history");
}

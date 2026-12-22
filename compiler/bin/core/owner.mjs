// Inventory the actual declarations before running either inspection or CI.
// Bind the answers to the same source and peer snapshots.
import { prepare,structural } from "./analysis.mjs";
import { requireThat,same } from "../model/load.mjs";

export function owner(compiler,file,opts,result) {
  const units = [structural(compiler,file,opts)];
  if (opts.peer) units.push(structural(compiler,opts.peer));
  const names = new Set(opts.required);
  for (const [i,u] of units.entries()) {
    prepare(u,units[1-i]);
    const prefix = i ? "peer/" : "";
    const {file,role,declarations,questions} = u.report;
    for (const {kind,name,body,line,origin,spec} of declarations) {
      if (kind === "invariant") names.add(prefix+"Inv_"+name);
      else if (kind === "witness") names.add(prefix+"Reach_"+name);
      else if (kind === "liveness") {
        opts.temporal = true;
        const fair = declarations.some(d=>d.kind === "fair");
        names.add(prefix+"model/"+(fair ? "fair/" : "")+"Live_"+name);
      } else if (["fair","assumes"].includes(kind)) {
        result.assumptions.push({file,line,kind,name,body,origin,spec});
      } else throw Error("Unknown owner declaration "+kind);
    }
    for (const q of questions) {
      if (q.kind === "replyCalculation") names.add(prefix+q.id);
      if (q.kind !== "enforce") continue;
      if (!q.reply || q.id.startsWith("caller/")) names.add(prefix+q.id);
      else {
        // An incoming guard is validated at runtime. For a local call
        // require the corresponding implication on the worker proposal.
        const link = role === "task" && u.input.graph.plan.replySchema.operations
          .some(op=>op.operation === q.operation && op.mode === "local");
        if (link) names.add((i ? "" : "peer/")+"caller/"+q.operation+"/"+q.label);
        else result.boundaries.push({file,id:q.id,scope:"Incoming reply checked at runtime. Provider compliance unknown."});
      }
    }
  }
  if (opts.upgradeFrom) {
    const standalone = units[0].report.role === "standalone";
    for (const key of ["schema","frames","decisions","acceptance","continuation",standalone ? "recovery" : "partial"])
      names.add("upgrade/"+key);
  }
  if (opts.joint) names.add("joint/flush");
  opts.required = [...names];
  requireThat(!opts.lean || opts.peer || opts.temporal,"--lean needs a peer or temporal model");
  return units;
}

export function checkOwner(units,core) {
  requireThat(same(units.map(u=>u.report.input),core.subjects.map(s=>s.input)),
    "Owner inputs changed during verification");
}

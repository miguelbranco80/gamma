import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { schedule } from "./schedule.mjs";
import { checkModel } from "./temporal.mjs";
import { jointCycles } from "./joint-cycles.mjs";
import { matchLinked } from "./joint-history.mjs";
import { linked } from "./linked.mjs";
import { renderLinked } from "./linked-tla.mjs";

export function composition(task,worker,options) {
  return linked(schedule(task,options),schedule(worker,options));
}

export async function jointReview(task,worker,root,options) {
  const out = root && join(root,"joint");
  if (out) mkdirSync(out,{mode:0o700});
  const g = composition(task.countTable,worker.countTable,options);
  const local = g.task.g.table.shape.local;
  const checked = checkModel(g,renderLinked(g),out);
  return {operation:local.operation,callers:2,capacity:2,
    inputs:{task:task.report.temporal.projection.digest,worker:worker.report.temporal.projection.digest},
    scope:"Two fresh callers, one active batch, one recovering store. Clock bands and external choices remain abstract.",
    scheduler:"Eventually stable host. Weak fairness per endpoint action and for eligible flush. Caller starts and outside inputs are optional.",
    service:"Only service/ assumes recurring opportunities for successful publication in the projection imply recurring publication.",
    limits:["No free local answer. The caller's fair declaration is excluded.",
      "Reply rejection may recur. Payloads, receipt availability and individual delivery truth require separate evidence.",
      "Abstract guards can admit a publication even if no real receipt exists."],
    cycles:await jointCycles(task,worker,g,checked.results,out),
    histories:worker.jointRuns.map(({trace,run})=>({trace,...matchLinked(task,worker,g,run)})),
    ...checked};
}

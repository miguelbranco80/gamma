// A compiler may emit an incomplete term. Exercise that case before
// integrity checking as well as edits to an already checked plan.
import { execFileSync } from "node:child_process";
import { checkedInductionPlan } from "../../compiler/bin/model/induction.mjs";

export function alteredPlan(gamma,file,edit) {
  const plan = JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
  edit(plan);
  return checkedInductionPlan(plan);
}

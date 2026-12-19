import { execFileSync } from "node:child_process";
import { checkedInductionPlan } from "../model/induction.mjs";
import { hash } from "../model/load.mjs";
import { attempts } from "./graph.mjs";

export function load(compiler,file,policy,out) {
  const args = ["__core-plan",file,...(policy ? [policy] : [])];
  const source = execFileSync(compiler,args,{encoding:"utf8",timeout:20000,maxBuffer:16<<20,stdio:"pipe"});
  const { plan:raw,resources,items,exchanges,policy:text,offset } = JSON.parse(source);
  const plan = checkedInductionPlan({ ...raw,resources,exchanges },undefined,{events:true,guardOut:out});
  const declarations = items.map(item => {
    const owner = offset > 0 && item.line > offset;
    return { ...item, origin:owner ? "policy" : "program",line:owner ? item.line - offset : item.line };
  });
  return { graph:attempts(plan), declarations, policy:text, policyDigest:text === null ? null : hash(text) };
}

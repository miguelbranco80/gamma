import { execFileSync } from "node:child_process";
import { checkSource,prepareSource } from "../model/checked-plan.mjs";
import { checkEffects } from "../model/decision-coverage.mjs";
import { hash,requireThat } from "../model/load.mjs";
import { attempts } from "./graph.mjs";

// Keep the structural inventory separate from correspondence checks
// which can themselves require Z3. Never authorize a proof from this alone.
export function inspect(compiler,file,policy,fixed=[]) {
  const args = ["__core-plan",file,...(policy ? ["--policy",policy] : []),
    ...fixed.flatMap(v=>["--fixed-window",v])];
  const source = execFileSync(compiler,args,{encoding:"utf8",timeout:20000,maxBuffer:16<<20,stdio:"pipe"});
  const { plan:raw,resources,items,checks,exchanges,windows,policy:text,offset,specBase,sources } = JSON.parse(source);
  requireThat(sources?.length,"Missing parsed input inventory. Rebuild the Gamma compiler");
  // Source text and checkout paths are unnecessary in a CI report.
  const identity = {plan:hash(source),modules:sources.map(([name,body])=>({name,digest:hash(body)}))};
  if (raw.loops) return {graph:{plan:{...raw,digest:hash(raw.source)}},identity,checks,
    declarations:[],windows:[],policy:null,policyDigest:null};
  // Keep the decision's existing IDs and share additional literals
  // across every incoming and outgoing predicate in a decision.
  const strings = [...new Set([...raw.strings,...exchanges.entries.flatMap(e=>e.predicate?.strings ?? [])])];
  const plan = prepareSource({ ...raw,strings,resources,exchanges });
  const declarations = items.map(item => {
    const owner = offset > 0 && item.line > offset;
    const external = !owner && specBase > 0 && item.line > specBase;
    return { ...item, origin:owner ? "policy" : "program", ...(external && {spec:true}),
      line:item.line - (owner ? offset : external ? specBase : 0) };
  });
  requireThat(Array.isArray(checks),"Missing commit check inventory. Rebuild Gamma");
  for (const rule of checks) if (specBase && rule.line > specBase) {
    rule.line -= specBase;
    rule.spec = true;
  }
  return { graph:attempts(plan), identity, declarations, checks, windows, policy:text, policyDigest:text === null ? null : hash(text) };
}

export function qualify(input,out) {
  const plan = input.graph.plan;
  checkSource(plan,{guardOut:out,checkViews:true});
  checkEffects(plan);
  return input;
}

export function load(compiler,file,policy,out,fixed) {
  return qualify(inspect(compiler,file,policy,fixed),out);
}

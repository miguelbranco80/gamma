// Input identities are separate from answers. The portable TypeScript
// module uses the package import. The runner binds that import locally
// and verifies the same bytes after normalizing just that binding.
import { readdirSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hash,requireThat,same } from "../model/load.mjs";
import { inspect } from "./load.mjs";

const runtimeDir = fileURLToPath(new URL("../../../runtime/src/",import.meta.url));

function runtime() {
  const modules = readdirSync(runtimeDir,{recursive:true}).filter(k=>k.endsWith(".ts")).sort()
    .map(k=>({name:k.replaceAll("\\","/"),digest:hash(readFileSync(join(runtimeDir,k)))}));
  requireThat(modules.some(m=>m.name === "index.ts"),"Missing runtime entry");
  return {modules,digest:hash(JSON.stringify(modules))};
}

export function profile({temporal,monotone,fifo,peer,joint,lean,upgradeFrom,required=[]}) {
  return {node:process.version,sqlite:process.versions.sqlite,runtime:runtime(),linked:!!peer,lean:!!lean,
    ...(upgradeFrom && {upgrade:true}),requested:[...required],schedule:temporal ? {ordered:!!monotone,fifo:fifo ?? 0,...(joint && {joint:true})} : null};
}

export function archiveProgram(unit) {
  if (!unit.out) return;
  const source = unit.input.graph.plan.source;
  const file = "program.ts";
  const digest = hash(source);
  requireThat(digest === unit.report.program,"Changed program before certification");
  writeFileSync(join(unit.out,file),source,{flag:"wx"});
  unit.report.artifact = {file,digest};
}

// Detect a changing checkout or policy across the actual build and
// verification. Include imported declarations even when the compiler
// emits identical executable code for the two versions.
export function checkInputs(compiler,units,options,stamp) {
  requireThat(same(profile(options),stamp),"Verification profile changed during review");
  for (const [i,u] of units.entries()) {
    const {policy,fixed} = i ? {} : options;
    const fresh = inspect(compiler,u.file,policy,fixed);
    requireThat(same(fresh.identity,u.report.input) && fresh.graph.plan.digest === u.report.compiled,
      "Verification inputs changed during review of "+u.report.file);
  }
}

// A descriptive rerun, never a gate or an estimate of production coverage.
// Count each operation/field once. Equation rows can cover many fields.
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { corpus } from "./bare.mjs";
import { inductionPlan, induct } from "../../compiler/bin/model/induction.mjs";
import { requestLimitMessages } from "../../compiler/bin/model/request-limit-text.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const holdout = resolve(import.meta.dirname,"../auto-holdout");
const scratch = mkdtempSync(join(tmpdir(),"gamma-limit-corpus-"));
const bare = join(scratch,"bare");

function score(group,root,file) {
  const plan = inductionPlan(gamma,join(root,file));
  const fields = new Set();
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends) {
    for (const [k,t] of Object.entries(s.shape)) {
      if ((t === "Int" || t === "Nat") && !k.includes("#")) fields.add(s.operation + "/" + k);
    }
  }
  const { requestLimits:limits, outgoing, states } = induct(plan);
  if (limits.status === "unverified" || outgoing.status !== "analyzed") {
    throw Error(file + " · " + (limits.error ?? outgoing.error));
  }
  const saved = states.flatMap(s => s.facts.filter(f => /^saved(\.|$)/.test(f.a) &&
    /^start\./.test(f.b) && ["<=",">="].includes(f.op)).map(f => ({ state:s.tag,...f })));
  return { group, file, digest:plan.digest, fields:fields.size, saved, equationRows:outgoing.rows.length,
    results:limits.rows, facts:limits.rows.flatMap(r => r.facts).length,
    displayed:requestLimitMessages(limits,outgoing) };
}

try {
  const rows = [
    ...corpus(bare).filter(f => f.executable).map(f => score("stripped",bare,f.file)),
    ...globSync("**/*.gamma",{cwd:holdout}).sort().map(file => score("holdout",holdout,file)),
  ];
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows,null,2));
  else for (const [group,apps] of Map.groupBy(rows,r => r.group)) {
    console.log(group,apps.length,"executables,",apps.filter(x => x.fields).length,"with numeric requests,",
      apps.reduce((n,x) => n+x.fields,0),"numeric fields,",
      apps.reduce((n,x) => n+x.equationRows,0),"existing equation rows of all types");
    console.log(apps.filter(x => x.facts).length,"executables with inferred limits,",
      apps.reduce((n,x) => n+x.facts,0),"facts,",apps.filter(x => x.displayed.length).length,"with additional summaries");
    for (const row of apps) for (const text of row.displayed) console.log(" ",row.file,"·",text);
  }
} finally {
  rmSync(scratch,{recursive:true,force:true});
}

// Thin CLI client. No custom parser, decision emulator or report files.
// Public verify can also check adjacent outcomes. Those examples are
// never given to the witness sampler.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { requireThat } from "../../../compiler/bin/model/load.mjs";

const compiler = resolve(process.env.GAMMA ?? join(import.meta.dirname,"../../../compiler/bin/gamma"));
export function probe(file,policy) {
  const args = ["verify",file,...(policy ? ["--policy",policy] : []),"--json"];
  const result = spawnSync(compiler,args,{encoding:"utf8",timeout:180000,maxBuffer:64<<20});
  if (result.error) throw result.error;
  requireThat([0,1].includes(result.status), result.stderr.slice(0,600) || "Failed to obtain verification report");
  const report = JSON.parse(result.stdout);
  const rows = report.witnesses.map(w => {
    const info = { name:w.name, model:w.modelStatus ?? w.status, source:w.sourceCheck?.status,
      prefix:w.trace.map(t=>({ event:t.event,state:t.state })) };
    if (w.status === "refuted") return { ...info, status:"refuted", states:w.sourceCheck.excludedStates };
    if (w.status !== "reached") return { ...info, status:"no-model-witness" };
    return { ...info, ...w.execution };
  });
  return { file,policy,verification:report.status,diagnostics:report.diagnostics,assumptions:report.assumptions,rows };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [file,policy] = process.argv.slice(2);
  requireThat(file && process.argv.length <= 4,"usage: node probe.mjs FILE.gamma [OWNER.policy]");
  console.log(JSON.stringify(probe(file,policy),null,2));
}

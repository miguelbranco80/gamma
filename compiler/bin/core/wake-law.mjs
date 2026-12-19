// Preserve signed times. Keep one work item per observed row. Erase
// payloads and names only after the executable eligibility checks.
import { requireThat,same } from "../model/load.mjs";
import { checkWakes } from "./eligibility.mjs";

function instant(t) {
  requireThat(Number.isSafeInteger(t),"Invalid scheduler instant");
  return t < 0 ? "("+t+")" : String(t);
}

function advice(wake) {
  switch (wake.kind) {
    case "RunnableNow": return ".ready";
    case "Blocked": return ".blocked";
    case "DueAt": return "(.later "+instant(wake.dueAtMs)+")";
    default: throw Error("Unknown scheduler advice");
  }
}

function wakeStatement({at,wake,commands,timers,reservations}) {
  const items = [];
  for (const c of commands) {
    switch (c.status) {
      case "Cancelled": case "Settled": items.push(".retired"); break;
      case "Pending": items.push(".pending"); break;
      case "Dispatched": {
        requireThat(typeof c.local === "boolean","Missing scheduler boot");
        const held = reservations.some(([id,g])=>c.attemptId === id && c.claimGen === g);
        items.push(".sent "+c.local+" "+held+" "+instant(c.lease));
        break;
      }
      default: throw Error("Unknown scheduler request");
    }
  }
  for (const t of timers) {
    switch (t.status) {
      case "Cancelled": case "Fired": items.push(".retired"); break;
      case "Active": items.push(".timer "+instant(t.due)); break;
      default: throw Error("Unknown scheduler timer");
    }
  }
  return "Correct "+instant(at)+" ["+items.join(", ")+"] "+advice(wake);
}

export function wakeInstance(index,cut) {
  const statement = wakeStatement(cut);
  requireThat(Number.isSafeInteger(index) && index >= 0,"Invalid scheduler sample");
  const name = "Wake"+index;
  return {statement,names:[name],source:`
open Gamma.Wake in
theorem ${name} : ${statement} :=
  correct _ _ rfl
#print axioms ${name}
`};
}

export function wakeInstances(units) {
  const instances = [], histories = [], seen = new Map();
  let cuts = 0;
  for (const [subject,u] of units.entries()) {
    const rows = u.report.wakes ?? [], samples = u.countEvidence?.samples ?? [];
    requireThat(rows.length === samples.length,"Missing scheduler observations");
    for (const [i,{trace,run}] of samples.entries()) {
      const stamp = checkWakes(trace,run);
      requireThat(same(rows[i],stamp),"Different scheduler observations before Lean check");
      const proofs = run.wakes.map(cut=>{
        const proof = wakeInstance(instances.length,cut), {statement} = proof;
        if (!seen.has(statement)) {
          instances.push(proof);
          seen.set(statement,proof.names[0]);
        }
        cuts++;
        return seen.get(statement);
      });
      histories.push({subject,trace,digest:stamp.digest,proofs});
    }
  }
  return {cuts,instances,histories};
}

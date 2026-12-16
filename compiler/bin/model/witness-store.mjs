// Only a fresh ordinary build, the real runner and complete committed
// observations can turn a candidate into evidence for a witness.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitStep } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { endpoints, evaluate, modelAnswer, modelStep } from "./witness-condition.mjs";

// The source and the committed answer are different evidence. If
// either the actual path or its named endpoint was proved impossible,
// keep both records and block verification, even for an optional example.
export function conflict(observed,source) {
  const excluded = new Set([...(source?.traceExclusions ?? []),...(source?.excludedStates ?? []),
    ...(source?.excludedResults ?? [])]);
  if (excluded.has(observed.result)) return observed.result;
  return observed.trace.find(s=>excluded.has(s.state))?.state;
}

export function evidence(p, term, { state, trace, states, rows }, model) {
  const pending = rows.filter(r => ["Dispatched","Pending"].includes(r.status)).map(r => r.kind);
  const observed = { ...endpoints(p,state), pending, sent:rows.map(r => r.kind), trace };
  if (typeof state.value?.tag === "string") observed.result = state.tag+"."+state.value.tag;
  const proof = evaluate(term,observed);
  requireThat(proof.holds,"The witness formula was false at the committed endpoint");
  requireThat(states.length === trace.length && trace.length && same(state,states.at(-1)),
    "Readback disagrees with the committed state");
  if (model) {
    requireThat(model.length === trace.length && trace.every((s,i) =>
      modelStep(model[i],s) && modelAnswer(model[i],p,states[i])),
      "SQLite chose a different labeled path or public answer");
  }
  return { observed, proof, rows };
}

export async function committed(p, term, path, model) {
  const lost = path.some(s => s.input.event?.kind.endsWith("::UncertainCrash"));
  const dir = lost && mkdtempSync(join(tmpdir(),"gamma-boots-"));
  const retry = path.some(({input},i) => input.event?.kind.endsWith("::TimedOut") &&
    path[i+1]?.input.atMs === input.atMs && path[i+1]?.input.event?.attemptId);
  const witness = { dbPath:dir ? join(dir,"run.db") : undefined, states:[], reboots:[], reclaims:[],
    leaseMs:retry ? 1 : undefined };
  try {
    return await scriptedRun(p, async run => {
      const inputs = [];
      for (const [i,step] of path.entries()) {
        const next = path[i+1]?.input;
        // A strictly earlier read deadline can explain an otherwise
        // simultaneous timeout and success. Require an actual retry.
        witness.nextRead = next?.atMs === step.input.atMs && next.event?.attemptId &&
          !/::(TimedOut|Expired|UncertainCrash)$/.test(next.event.kind) ? next.event : undefined;
        // The proposal points at a timer slot. The store delivers a
        // durable timer ID. Report only the actual delivery.
        const delivered = await commitStep(run,step);
        inputs.push({ atMs:step.input.atMs, ...delivered });
      }
      const { trace, calls } = run;
      const { states, reboots, reclaims } = witness;
      const rows = run.store.db.prepare("SELECT attempt_id AS id, kind, status, claim_gen AS generation FROM outbox ORDER BY attempt_id").all();
      return { ...evidence(p,term,{ state:run.state(), trace, states, rows },model), inputs, calls, reboots, reclaims };
    }, { witness });
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

// Bind a theorem to each observed request. Many requests have exactly
// the same projection after erasing identifiers and payloads. Share the
// proof in that case and retain every reference to the original history.
import { hash,requireThat,same } from "../model/load.mjs";
import { account } from "./transport.mjs";

const answers = run=>run.history.filter(h=>!h.rolledBack && h.input.event?.attemptId !== undefined)
  .map(h=>h.input.event);

export function receipt(trace,run) {
  const {transport} = run;
  return {trace,attempts:transport.rows.length,changes:transport.changes.length,
    digest:hash(JSON.stringify([transport,answers(run)]))};
}

function nat(n) {
  requireThat(Number.isSafeInteger(n) && n >= 0,"Invalid natural number in outbox proof");
  return n;
}

function row(status,g,reply,called) {
  nat(g);
  switch (status) {
    case "Pending": return ".pending "+g;
    case "Dispatched": return ".active "+g+" "+Boolean(called);
    case "Invoked": return ".active "+g+" true";
    case "Cancelled": return ".retired "+g+" none";
    case "Settled": return ".retired "+g+" (some "+nat(reply)+")";
    default: throw Error("Unknown outbox observation");
  }
}

function move({status,prevStatus}) {
  switch (status) {
    case "Pending": return "(.reset rfl)";
    case "Dispatched": return ".claim";
    case "Invoked": return ".invoke";
    case "Cancelled": return prevStatus === "Pending" ? ".cancelPending" : ".cancelActive";
    case "Settled": return ".settle";
    default: throw Error("Unknown outbox move");
  }
}

// Keep the observed generation on the reply distinct from that of the
// SQL row, and check the final state and call count from separate logs.
export function generationInstance(index,{mode,changes,saved,reply,calls}) {
  const [issue,...rest] = changes;
  requireThat(issue?.status === "Pending" && issue.claimGen === 0 &&
    ["read","write"].includes(mode),"Invalid start for outbox proof");
  const m = mode === "read", ns = "Attempt"+nat(index);
  const names = [ns+".observed",ns+".counted"];
  const rows = rest.map(e=>row(e.status,e.claimGen,reply)).join(", ");
  const last = row(saved.status,saved.claimGen,reply,calls.includes(saved.claimGen));
  const proof = rest.reduceRight((p,e)=>`(.more ${move(e)} ${p})`,".done");
  const source = `
namespace ${ns}
open Gamma.Outbox
theorem observed : Log ${m} (.pending 0) [${rows}] (${last}) :=
  ${proof}
theorem counted : counts ${m} ${nat(calls.length)} (${last}) :=
  simulation observed (n:=0) (.issue .start)
end ${ns}
${names.map(name=>"#print axioms "+name).join("\n")}
`;
  return {names,source};
}

export function generationInstances(units) {
  const instances = [], reused = new Map(), histories = [];
  let attempts = 0;
  for (const [subject,u] of units.entries()) {
    const samples = u.countEvidence?.samples ?? [], inventory = u.report.outbox ?? [];
    requireThat(samples.length === inventory.length,"Missing observed outbox history");
    requireThat(new Set(inventory.map(s=>s.trace)).size === inventory.length,"Duplicate outbox history");
    for (const [i,{trace,operations,run}] of samples.entries()) {
      const stamp = receipt(trace,run);
      requireThat(same(stamp,inventory[i]) && same(account(run,u.p.layout),operations),
        "Different outbox history before Lean check");
      const {changes,rows,calls} = run.transport;
      const chains = new Map(rows.map(saved=>[saved.attemptId,{saved,changes:[],calls:[]}]));
      for (const e of changes) chains.get(e.attemptId).changes.push(e);
      for (const c of calls) chains.get(c.attemptId).calls.push(c.claimGen);
      for (const e of answers(run)) chains.get(e.attemptId).reply = e.claimGen;
      const records = [];
      for (const [attemptId,data] of chains) {
        const operation = data.changes[0].command.kind;
        const mode = u.p.layout.operations[operation].mode;
        const typed = u.input.graph.plan.replySchema.operations.filter(o=>o.operation === operation);
        requireThat(typed.length === 1 && typed[0].mode === mode,"Different declared outbox mode");
        const projection = {mode,changes:data.changes.map(({status,claimGen,prevStatus})=>({status,claimGen,prevStatus})),
          saved:{status:data.saved.status,claimGen:data.saved.claimGen},reply:data.reply,calls:data.calls};
        const key = JSON.stringify(projection);
        if (!reused.has(key)) {
          const proof = generationInstance(instances.length,projection);
          instances.push(proof);
          reused.set(key,proof.names);
        }
        records.push({attemptId,operation,mode,calls:data.calls.length,settlements:Number(data.reply !== undefined),
          theorems:reused.get(key)});
      }
      attempts += records.length;
      histories.push({subject,trace,digest:stamp.digest,records});
    }
  }
  return {instances,histories,attempts};
}

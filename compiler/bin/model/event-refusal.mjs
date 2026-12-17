// A single refused caller in a fresh SQLite store can explain an open
// branch. It cannot establish that all callers or that branch are blocked.
import {ContractError} from "../../../runtime/src/index.ts";
import {checkEarly,replayEarly} from "./early-input-run.mjs";
import {hash,same} from "./load.mjs";

const tables=["envelopes","consumed_events","outbox","timers","deferred_inbox"];
function snapshot({store,trace,emits,claims,calls}) {
  checkEarly(!store.db.isTransaction,"Unclosed caller transaction");
  const rows=tables.map(name=>store.db.prepare("SELECT * FROM "+name+" ORDER BY rowid").all());
  return structuredClone({rows,trace,emits,claims,calls});
}

export async function confirmRefusal(fresh,{path,input,rule}) {
  checkEarly(fresh.machine.inputs.events.has(input.event.kind) && input.event.eventId,
    "Missing caller identity for refusal");
  async function after(run) {
    const before=snapshot(run);
    let error;
    try { await run.step(input); } catch (e) { error=e; }
    checkEarly(error instanceof ContractError && same(rule,fresh.checks.failure(error)),
      "SQLite did not reproduce the same refused caller");
    checkEarly(same(before,snapshot(run)),"Refused caller changed durable work or observations");
  }
  const {commits}=await replayEarly(fresh,path,undefined,{after});
  return {rule,inputs:[...commits.map(x=>x.input),input],prior:commits.at(-1).state};
}

export function refusalStamp(digest,r) {
  const parts=[digest,r.state,r.event,r.line,r.refusal,r.additionalRefusals];
  if (r.sends) parts.push(r.sends);
  return hash(JSON.stringify(parts));
}

export function checkedRefusals(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed") return [];
  const branches=report.rows.filter(r=>r.status==="open" && r.refusal);
  const singles=(report.singleExits??[]).filter(r=>r.status==="conflict" && r.refusal?.conflict);
  return [...branches,...singles].filter(r=>r.refusalEvidence===refusalStamp(digest,r))
    .flatMap(r=>[r.refusal,...(r.additionalRefusals??[])].map(refusal=>({
      state:r.state,event:r.event,line:r.line,refusal
    })));
}

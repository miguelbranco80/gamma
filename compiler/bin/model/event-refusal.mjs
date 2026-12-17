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
  return hash(JSON.stringify([digest,r.state,r.event,r.line,r.refusal]));
}

export function refusalLines(report,digest,brief=false) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed") return [];
  const lines=[];
  for (const r of report.rows) {
    if (r.status!=="open" || !r.refusal || r.refusalEvidence!==refusalStamp(digest,r)) continue;
    const {rule,inputs}=r.refusal;
    const {atMs,event}=inputs.at(-1);
    const where=rule.name+" L"+rule.line+" blocked "+rule.operation;
    const body=event.payload===undefined ? "" : " "+JSON.stringify(event.payload);
    if (brief) {
      const summary=x=>"One SQLite trial · "+r.state+" + "+r.event+x+" · "+where+". Rolled back.";
      const full=summary(body);
      lines.push(full.length<=126 && full.replace(/\s+/g," ")===full ? full : summary(""));
    } else {
      lines.push("Open · "+r.state+" · "+r.event+" L"+r.line+". In one SQLite trial, "+where+
        ". State, input IDs, queues and timers were unchanged.");
      lines.push("  Last input at "+atMs+" ms · "+r.event+body+".");
    }
  }
  return lines;
}

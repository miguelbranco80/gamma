// A single refused caller in a fresh SQLite store can explain an open
// branch. It cannot establish that all callers or that branch are blocked.
import {ContractError,sameValue} from "../../../runtime/src/index.ts";
import {checkEarly,replayEarly} from "./early-input-run.mjs";
import {hash,same} from "./load.mjs";

const tables=["envelopes","consumed_events","outbox","timers","deferred_inbox","machine_owners"];
function snapshot({store,trace,emits,claims,calls}) {
  checkEarly(!store.db.isTransaction,"Unclosed caller transaction");
  const rows=tables.map(name=>store.db.prepare("SELECT * FROM "+name+" ORDER BY rowid").all());
  return structuredClone({rows,trace,emits,claims,calls});
}
export {snapshot as refusalSnapshot};

export async function confirmRefusal(fresh,{path,input,rule,commands,decision}) {
  let observed,called;
  if (commands) {
    const m=fresh.machine, protocol=m.protocol;
    fresh={...fresh,machine:{...m,step(...args) {
      if (observed) called.push(structuredClone([args[0],args[1],args[3],args[4]]));
      return m.step(...args);
    },protocol:{...protocol,decision(...args) {
      if (!observed) return protocol.decision(...args);
      const trial={commands:structuredClone(args[1].outboxCmds),decision:structuredClone(args[1])};
      observed.push(trial);
      try { return protocol.decision(...args); }
      catch (e) { trial.error=e; throw e; }
    }}}};
  }
  const alarm=commands && fresh.machine.inputs.timers.has(input.event.kind) && input.event.timerId;
  checkEarly(alarm || fresh.machine.inputs.events.has(input.event.kind) && input.event.eventId,
    "Missing caller or timer identity for refusal");
  async function after(run) {
    // The generated frame numbers active timers, SQLite allocates a
    // durable generation. Require the scheduled name and due instant.
    if (alarm) input={...input,event:{...input.event,timerId:run.due(input)}};
    const before=snapshot(run);
    let error;
    const expected=commands && structuredClone([run.state(),input.event,input.atMs,run.store.getContext("sample")]);
    if (commands) { observed=[]; called=[]; }
    try {
      if (alarm) await run.fireForRefusal(input);
      else await run.step(input);
    } catch (e) { error=e; }
    checkEarly(error instanceof ContractError && same(rule,fresh.checks.failure(error)),
      "SQLite did not reproduce the same refused caller");
    if (commands) checkEarly(observed.length===1 && observed[0].error===error &&
      same(commands,observed[0].commands),"Different direct requests in SQLite");
    if (commands) checkEarly(sameValue(called,[expected]) && sameValue(observed[0].decision,decision),
      "Different deciding input, state or direct decision in SQLite");
    checkEarly(same(before,snapshot(run)),"Refused caller changed durable work or observations");
  }
  const {commits}=await replayEarly(fresh,path,undefined,{after});
  return {rule,inputs:[...commits.map(x=>x.input),input],prior:commits.at(-1).state,
    ...commands && {commands,context:path.at(-1).frame.context}};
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

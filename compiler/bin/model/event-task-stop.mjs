// A caller can end a task while it still awaits a remote result. Bind
// the actual Writer and inspect this ticket before any local delivery.
import {checkEarly as check} from "./early-input-run.mjs";
import {optionsMatch} from "./event-options.mjs";
import {valueAt} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {outbox} from "./replay-commands.mjs";
import {replayTaskPrefix} from "./reply-task-run.mjs";

export async function replayTaskStop(p,path,claim,position) {
  const [cell]=claim.cells, last=path.at(-1);
  requireThat(p.machine.local?.role==="task" && claim.taskStop===p.machine.local.operation &&
    claim.cells.length===1 && cell.index===0 && cell.entered && cell.terminal && !cell.condition &&
    !cell.arm && !cell.queue && !cell.unknown.length && !position && !claim.timer &&
    !claim.boundary?.deferred.length && path.length>=2 && path.every(s=>s.steps.length===1 &&
      !s.steps[0].ignored && !s.steps[0].deferred && !s.frame.waiting && !s.frame.deferred.length),
    "Need a direct terminal decision before handoff");
  return replayTaskPrefix(p,path,(run,record)=>{
    const {inputs,prior,context,state,caller}=record;
    const {event,atMs}=inputs.at(-1);
    check(prior.tag===claim.state && event.kind===claim.event && p.machine.inputs.events.has(event.kind) &&
      state.tag===cell.to && p.machine.terminalTags.has(state.tag) && !caller.waiting &&
      last.entries[0] && !last.queued.flat().length && !last.frame.timers.length &&
      !last.frame.pending.length,"Different terminal task decision");
    const vars={input:event.payload,start:context,saved:prior.value,now:atMs};
    const output={saved:state.value};
    check(optionsMatch(cell,vars,output),"Different terminal task constructor");
    for (const {field,value} of cell.values) {
      const actual=observed(output,field);
      check(actual!==undefined && actual===valueAt(value,vars),"Different terminal task field");
    }
    const receipt=run.store.db.prepare("SELECT instance_id FROM consumed_events WHERE event_id=?").all(event.eventId);
    check(receipt.length===1 && receipt[0].instance_id===caller.id,"Missing or misrouted task input");
    const previous=path.at(-2).frame.pending, attempts=outbox(run);
    check(!run.store.db.prepare("SELECT 1 FROM outbox WHERE instance_id<>? LIMIT 1").get(caller.id),
      "Different remote request owner");
    const retired=previous.map(cmd=>{
      const row=attempts.find(x=>x.attemptId===cmd.attemptId);
      check(row?.status==="Cancelled" && row.kind===cmd.kind,"Different retirement of a remote request");
      return {attemptId:row.attemptId,kind:row.kind,status:row.status};
    });
    return {index:0,...record,retired};
  });
}

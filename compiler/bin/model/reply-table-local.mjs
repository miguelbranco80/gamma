// A task's call only adds a waiting address at the remote commit.
// A Writer can synchronously resume its caller in the Writer transaction.
// Never use that second transaction as a single-party reply boundary.
import {requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

export function remoteCaller(p,operation,handlers) {
  const m=p.machine, port=m.local;
  if (!port) return true;
  return port.role==="task" && m.source.task && operation!==port.operation &&
    p.layout.operations[port.operation]?.mode==="local" && !m.inputs.replies.has(port.reply) &&
    handlers.every(h=>h.event!==port.reply && h.routes.every(r=>{
      if (r.localReplies.length) return false;
      const calls=r.sends.filter(s=>s.kind==="local");
      if (!calls.length) return true;
      return r.sends.length===1 && calls[0].operation===port.operation && calls[0].when==="true" &&
        r.entered && !m.terminalTags.has(r.to) && Object.hasOwn(m.source.states[r.to]?.on??{},port.reply);
    }));
}

export function callerId(p,path) {
  const port=p.machine.local;
  if (!port) return "sample";
  requireThat(p.replayWriter && p.info.local?.task.compiled===p.info.digest &&
    !path.some(s=>s.input.event?.kind===port.reply) && path.slice(0,-1).every(s=>!s.frame.waiting),
    "Need a bound task prefix before local delivery");
  if (!p.key) return "sample";
  const id=path[0].input.init[p.key], pair=JSON.parse(id);
  requireThat(Array.isArray(pair) && pair.length===2 && pair.every(x=>typeof x==="string" && x.length) &&
    JSON.stringify(pair)===id,"Invalid service ticket");
  return id;
}

// The single-instance replay has one real service ticket if keyed. A
// correct display alone would miss a lost, rewritten or misrouted call.
export function callerSnapshot(p,id,run,path) {
  if (!p.machine.local) return;
  const {db}=run.store, {frame}=path.at(-1), {state,waiting,pending}=frame;
  const rows=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON id=instance_id").all();
  const [row]=rows, done=p.machine.terminalTags.has(state.tag);
  const remote=db.prepare("SELECT instance_id,kind,attempt_id FROM outbox WHERE status IN ('Pending','Dispatched')").all();
  if (db.isTransaction || rows.length!==1 || row.id!==id || row.machine_name!==p.machine.name ||
      row.ver!==path.length || row.schema_ver!==p.machine.version || row.is_terminal!==Number(done) ||
      row.next_attempt_id!==frame.next || !same(JSON.parse(row.state_json),state) ||
      (p.key && frame.context[p.key]!==id) || pending.length+Number(!!waiting)!==Number(!done) ||
      !same(remote.map(r=>[r.instance_id,r.kind,r.attempt_id]),pending.map(c=>[id,c.kind,c.attemptId])))
    throw new RequestMismatch("SQLite changed the committed caller or its outstanding requests");
  const calls=db.prepare("SELECT * FROM local_calls").all(), [call]=calls;
  if (calls.length!==Number(!!waiting) || waiting && (waiting.kind!=="call" || call.caller!==id ||
      call.operation!==p.machine.local.operation || call.operation!==waiting.operation || call.wait_tag!==state.tag ||
      call.attempt_id!==waiting.attemptId || call.batch!==null || call.answer_json!==null ||
      !same(JSON.parse(call.subject_json),waiting.subject)))
    throw new RequestMismatch("SQLite changed the waiting local call");
  return {id,version:row.ver,state,waiting,writer:p.info.local.writer.compiled};
}

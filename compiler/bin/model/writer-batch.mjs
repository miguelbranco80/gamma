// Two real callers in a fresh store. The host assumption for this sample
// is deliberately narrow. A single external reply can vouch for the same
// value on the original subject of that request. No local event is injected.
import { requireThat, same } from "./load.mjs";
import { contains, Unsupported } from "./recover-local.mjs";

export function batchReplay(p,store,paths,current,check) {
  const { db } = store, { operation,reply } = p.local;
  const callers = paths.map((path,i) => {
    const { frame } = path.at(-1), { waiting } = frame;
    const id = p.key ? path[0].input.init[p.key] : "caller-" + (i + 1);
    requireThat(typeof id === "string" && id && waiting?.operation === operation &&
      (!p.key || frame.context[p.key] === id), "Missing caller identity or local wait");
    const pending = { seq:i+1, caller:id, operation, attempt_id:waiting.attemptId, wait_tag:frame.state.tag,
      subject_json:JSON.stringify(waiting.subject), batch:null, answer_json:null };
    return { id, path, frame, version:path.length, pending };
  });
  const [first,second] = callers;
  requireThat(first.id !== second.id, "A repeated ticket is not a second caller");
  const rows = () => db.prepare("SELECT * FROM local_calls ORDER BY seq").all().map(row => ({...row}));
  let batch, resumed, original;
  const binding = store.linkWriter(p.machine,p.writer.machine,(subject,evidence) => {
    const round = current();
    requireThat(batch && round?.seen && !round.checked && !resumed && round.claim.instanceId === batch &&
      same(subject,first.frame.waiting.subject), "Unexpected verification of first caller evidence");
    if (!contains(round.claim.payload,subject) || !same(evidence,round.reply.value))
      throw new Unsupported("The sample can only relay an external answer for the original queued subject");
    round.checked = { subject, evidence };
    return true;
  });
  function verify() {
    requireThat(same(rows(),callers.map(c => c.pending)), "Committed queue or caller answers changed");
    for (const c of callers) check(db,p.machine,c.id,c.frame,c.version,undefined,true);
  }
  function flush() {
    verify();
    batch = binding.flush();
    requireThat(batch && same(store.listActiveInstanceIds(p.writer.machine.name),[batch]),
      "Expected exactly one assigned batch");
    for (const c of callers) c.pending.batch = batch;
    verify();
    original = rows();
    const [head,tail] = original.map(r => JSON.parse(r.subject_json));
    const init = { batch,head,tail:{tag:"Some",value:tail} };
    return { queue:{operation,head,tail:init.tail}, input:{atMs:second.frame.now,init} };
  }
  function committed(step,decisions) {
    // The store commits the nested caller step before reporting the
    // outer Writer step. Check both traces and the resulting database.
    const { resume } = step;
    if (!resume) return;
    const { checked,claim } = current();
    const row = decisions.shift();
    requireThat(!resumed && checked && same(checked.evidence,resume.input.event.payload) &&
      row?.instanceId === first.id && row.eventKind === reply && row.nowMs === resume.input.atMs && !row.deferred &&
      row.phase === "Step" && row.stateTag === resume.frame.state.tag, "Expected one resumed caller from the verified reply");
    first.frame = resume.frame;
    first.version++;
    first.pending.answer_json = JSON.stringify(checked.evidence);
    resumed = { instance:first.id, event:resume.input.event, atMs:row.nowMs, state:first.frame.state,
      requestAttempt:claim.attemptId, committedVersion:first.version };
  }
  function evidence() {
    verify();
    requireThat(resumed && second.pending.answer_json === null, "Expected one resumed caller and one live wait");
    return { assigned:original, resumed, rows:rows() };
  }
  return { callers,flush,committed,verify,evidence,waiting:() => second.pending };
}

// Independent reader for a fresh one-store run. Use a second connection:
// during nested caller dispatch the writing connection sees staged rows.
import { DatabaseSync } from "node:sqlite";
import { requireThat,same } from "../model/load.mjs";

export function readOnly(file,read) {
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    db.exec("BEGIN");
    const result = read(db);
    db.exec("COMMIT");
    return result;
  } finally { db.close(); }
}

export function localQueue(db) {
  const [binding] = db.prepare("SELECT definition FROM local_binding").all();
  const [task,worker,operation,reply,signature] = JSON.parse(binding.definition);
  const tickets = db.prepare("SELECT * FROM local_calls ORDER BY seq").all().map(r=>({
    route:[r.caller,r.attempt_id],wait:r.wait_tag,operation:r.operation,seq:r.seq,
    subject:JSON.parse(r.subject_json),batch:r.batch,
    ...(r.answer_json !== null && {answer:JSON.parse(r.answer_json)})
  }));
  return {binding:{task,worker,operation,reply,signature},tickets};
}

export function snapshot(file) {
  return readOnly(file,db=>{
    const owners = db.prepare("SELECT id,machine_name,ver,is_terminal,state_json,context_json FROM envelopes "+
      "JOIN machine_owners ON id=instance_id ORDER BY id").all().map(r=>({
      id:r.id,machine:r.machine_name,version:r.ver,terminal:r.is_terminal === 1,
      state:JSON.parse(r.state_json),context:JSON.parse(r.context_json)
    }));
    const {binding,tickets} = localQueue(db);
    return {binding,owners,tickets};
  });
}

const answered = row=>Object.hasOwn(row,"answer");
const identity = ({route,wait,operation,seq,subject})=>({route,wait,operation,seq,subject});

// Check H = answered ++ waiting, assignment of the oldest entries, unique
// outstanding waits, and immutable routing and publication. Observations
// only cover sampled cuts. A receipt's truth needs a separate authority.
export function prefix(image,prior) {
  const {binding:b,owners,tickets} = image;
  const byId = new Map(owners.map(r=>[r.id,r]));
  if (prior) {
    requireThat(same(prior.binding,b),"Changed local interface");
    requireThat(prior.tickets.length <= tickets.length,"Lost local tickets");
  }
  const routes = new Set(), waiting = new Set(), batches = new Set();
  let published = 0, active = null, unassigned = false, count = 0, batch;
  for (const [i,r] of tickets.entries()) {
    const [id] = r.route, key = JSON.stringify(r.route), owner = byId.get(id);
    const old = prior?.tickets[i];
    if (old) {
      requireThat(same(identity(old),identity(r)),"Changed original ticket");
      if (old.batch !== null) requireThat(r.batch === old.batch,"Reassigned ticket");
      if (answered(old)) requireThat(same(old,r),"Changed published answer");
    }
    requireThat(!routes.has(key) && r.operation === b.operation && owner?.machine === b.task &&
      r.seq > (tickets[i-1]?.seq ?? 0),"Wrong local route");
    routes.add(key);
    if (r.batch === null) unassigned = true;
    else {
      requireThat(!unassigned && byId.get(r.batch)?.machine === b.worker,"Assignment skipped a ticket");
      if (batch !== r.batch) {
        requireThat(!batches.has(r.batch),"Split batch");
        batches.add(r.batch);
        batch = r.batch;
        count = 0;
      }
      requireThat(++count <= 2,"Exceeded local capacity");
    }
    if (answered(r)) {
      requireThat(i === published && r.batch !== null,"Out of order answer");
      published++;
    } else {
      requireThat(!waiting.has(id) && !owner.terminal && owner.state.tag === r.wait,"Wrong waiting caller");
      waiting.add(id);
      if (r.batch !== null) {
        requireThat(active === null || active === r.batch,"Multiple active batches");
        active = r.batch;
      }
    }
  }
  for (const owner of owners) if (owner.machine === b.worker)
    requireThat(batches.has(owner.id) && owner.terminal === (owner.id !== active),"Wrong worker completion");
  return {published,active,waiting:[...waiting],assigned:tickets.filter(r=>r.batch && !answered(r))};
}

// One outer reaction. Check causality against its independently observed
// transfer, evidence callback and nested generated caller decision.
export function publication(before,after,{transfer,accepted,resume}) {
  const old = prefix(before), current = prefix(after,before);
  requireThat(current.published === old.published+1,"Expected exactly one new answer");
  const index = old.published, r = after.tickets[index], [id] = r.route;
  requireThat(old.active && old.active === r.batch && transfer.kind === "reply" &&
    transfer.operation === r.operation && same(transfer.subject,r.subject) && same(transfer.value,r.answer),
    "Published answer differs from the worker proposal");
  requireThat(accepted?.ok === true && same(accepted.subject,r.subject) && same(accepted.answer,r.answer),
    "Missing evidence check at publication");
  const owner = image=>image.owners.find(x=>x.id === id);
  const a = owner(before), b = owner(after);
  requireThat(resume?.event?.kind === before.binding.reply && same(resume.event.payload,r.answer) &&
    same(resume.context,a.context) && b.version === a.version+1 && same(resume.state,b.state),
    "Different waiting caller, resume value or result");
  return r;
}

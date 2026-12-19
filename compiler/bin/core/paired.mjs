// Execute checked programs through the real local port. Adapters and
// receipt authority are supplied explicitly by the scenario. We collect
// evidence only in a fresh test store or its own reopened image.
import { createRunner,SqliteGammaStore } from "../../../runtime/src/index.ts";
import { outboxJournal } from "./outbox.mjs";
import { requireThat,same } from "../model/load.mjs";
import { prefix,publication,snapshot } from "./tickets.mjs";

export function paired({task,worker,dbPath,bootId,nowMs,execute,verify,prior,exclusiveRecovery}) {
  const image = ()=>snapshot(dbPath);
  const reservations = [], outbox = outboxJournal();
  class Measured extends SqliteGammaStore {
    claimPendingOutbox(...args) {
      const rows = super.claimPendingOutbox(...args);
      reservations.push(...structuredClone(rows));
      return rows;
    }
  }
  const store = new Measured({dbPath,bootId,nowMs,exclusiveRecovery});
  const proposals = [],claims = [],proofs = [],resumes = [],callerSteps = [];
  function observe(machine) {
    return { ...machine, step(...args) {
      const [,event,,,context] = args;
      const result = machine.step(...args);
      if (machine === worker) proposals.push(structuredClone({event,result}));
      if (machine === task) callerSteps.push(structuredClone({event,entered:!!result.entered}));
      if (machine === task && event.kind === task.local.reply)
        resumes.push({ ...structuredClone({event,context,state:result.nextState}),visible:image() });
      return result;
    }};
  }
  const client = observe(task), writer = observe(worker);
  const adapter = {
    execSend(c) {
      outbox.invoke(c);
      claims.push(structuredClone(c));
      return execute(c);
    },
    execEmit() { throw Error("Unexpected notification in local replay"); }
  };
  let queue,previous;
  try {
    outbox.attach(store);
    queue = store.linkWriter(client,writer,(subject,answer)=>{
      const record = structuredClone({subject,answer});
      proofs.push(record);
      record.ok = verify(subject,answer);
      return record.ok;
    });
    previous = image();
    prefix(previous,prior);
    if (prior) requireThat(same(prior,previous),"Local publication changed at restart");
  } catch (error) {
    store.close();
    throw error;
  }
  const callers = createRunner(client,store,adapter), batches = createRunner(writer,store,adapter);
  function checkpoint() {
    const current = image();
    prefix(current,previous);
    previous = current;
    return current;
  }
  async function step(batch) {
    const before = checkpoint(), counts = [proposals.length,proofs.length,resumes.length,claims.length];
    let stats,error;
    try { stats = await batches.pump(batch); }
    catch (e) { error = {name:e.name,message:e.message}; }
    const after = checkpoint();
    const decisions = proposals.slice(counts[0]), evidence = proofs.slice(counts[1]), nested = resumes.slice(counts[2]);
    const transfers = decisions.flatMap(p=>p.result.transfers ?? []);
    const result = {before,after,decisions,evidence,nested,claims:claims.slice(counts[3]),stats,error};
    // Only attest a single observed transfer. Multiple independent
    // decisions per pump need additional commit cuts for attribution.
    const delta = prefix(after).published-prefix(before).published;
    if (delta) {
      requireThat(delta === 1 && transfers.length === 1 && evidence.length === 1 && nested.length === 1,
        "Ambiguous local publication in one pump");
      requireThat(same(before.tickets,nested[0].visible.tickets) && same(before.owners,nested[0].visible.owners),
        "Uncommitted caller or answer visible to another connection");
      result.published = publication(before,after,{transfer:transfers[0],accepted:evidence[0],resume:nested[0]});
    } else if (error && decisions.length === 1) {
      requireThat(same(before,after),"Failed local transaction changed a caller, worker or ticket");
      // A claim is an earlier transaction. Its retirement must roll
      // back too. An already dispatched claim need not become pending.
      for (const c of result.claims) {
        const r = store.db.prepare("SELECT status,claim_gen FROM outbox WHERE instance_id=? AND attempt_id=?")
          .get(c.instanceId,c.attemptId);
        requireThat(r?.status === "Dispatched" && r.claim_gen === c.claimGen,"Failed reply retired its claim");
      }
      result.rolledBack = true;
    }
    return result;
  }
  function close() {
    try { outbox.detach(); } finally { store.close(); }
  }
  return {store,callers,batches,claims,transport:{claims:reservations,calls:claims,outbox},
    callerSteps,checkpoint,step,flush:queue.flush,close};
}

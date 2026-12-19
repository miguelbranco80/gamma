// Execute checked programs through the real local port. Adapters and
// receipt authority are supplied explicitly by the scenario. We collect
// evidence only in a fresh test store or its own reopened image.
import { createRunner } from "../../../runtime/src/index.ts";
import { fault } from "../model/source-inputs.mjs";
import { recorder } from "./replay.mjs";
import { measuredStore } from "../model/measured-store.mjs";
import { outboxJournal } from "./outbox.mjs";
import { requireThat,same } from "../model/load.mjs";
import { prefix,publication,snapshot } from "./tickets.mjs";

export function paired({task,worker,dbPath,bootId,nowMs,execute,verify,prior,exclusiveRecovery}) {
  const image = ()=>snapshot(dbPath);
  const reservations = [], outbox = outboxJournal({shared:true});
  const Measured = measuredStore(reservations,outbox);
  const store = new Measured({dbPath,bootId,nowMs,exclusiveRecovery});
  const proposals = [],claims = [],proofs = [],resumes = [],callerSteps = [];
  const sender = recorder(worker), receiver = recorder(task);
  function observe(machine,capture) {
    return { ...machine, step(...args) {
      const [,event,,,context] = args;
      capture.reset();
      const result = capture.machine.step(...args);
      if (machine === worker) proposals.push(structuredClone({event,result}));
      if (machine === task) callerSteps.push(structuredClone({event,entered:!!result.entered}));
      if (machine === task && event.kind === task.local.reply)
        resumes.push({ ...structuredClone({event,context,state:result.nextState}),visible:image() });
      return result;
    }};
  }
  const client = observe(task,receiver), writer = observe(worker,sender);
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
    let stats,error,failed;
    sender.reset();
    receiver.reset();
    try { stats = await batches.pump(batch); }
    catch (e) {
      error = {name:e.name,message:e.message};
      if (fault(e)) {
        const caller = receiver.failure(e), writer = sender.failure(e);
        // An invalid adapter value can fail before either endpoint
        // executes. A nested throw belongs to the receiving caller.
        if (caller.phase !== "delivery") failed = {owner:"task",attempt:caller};
        else if (writer.phase !== "delivery") failed = {owner:"worker",attempt:writer};
      }
    }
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
    } else if (error && (decisions.length === 1 || !decisions.length && failed?.owner === "worker")) {
      if (failed) result.failed = failed;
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
  return {store,callers,batches,claims,transport:{claims:reservations,calls:claims,outbox},
    callerSteps,checkpoint,step,flush:queue.flush,close:()=>store.close()};
}

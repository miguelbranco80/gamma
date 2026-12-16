// Exercise the generated public service, including its scope/ID encoding,
// adapter dispatch and recovery owner. Check the actual calls against the
// durable claims and committed events before publishing an example.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { methodOf, requireThat, same, wireKey } from "./load.mjs";

function method(kind) {
  const [service,op] = methodOf(kind).split(".");
  return service+"."+wireKey(op).replace(/^./,c=>c.toLowerCase());
}

function confirm(db,t,plan,answer,reopen,key) {
  const row = db.prepare("SELECT * FROM envelopes WHERE id=?").get(t.instanceId);
  requireThat(row && same(JSON.parse(row.context_json),{...t.args,[key]:t.instanceId}) &&
    !!row.is_terminal===!!answer,"Missing or different ticket");
  const rows = db.prepare("SELECT * FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(t.instanceId);
  requireThat(rows.length===plan.calls.length && t.calls.length===rows.length &&
    t.trace.length===rows.length+Number(!!answer),"Missing or extra ticket activity");
  for (const [i,r] of rows.entries()) {
    const c = t.calls[i], last = i===rows.length-1;
    requireThat(r.kind===c.kind && r.attempt_id===c.attemptId && r.claim_gen===c.claimGen &&
      same(JSON.parse(r.payload_json),c.payload) && !!r.readonly===c.readonly &&
      r.timeout_ms===c.timeoutMs && r.safe_until_ms===null && r.boot_id &&
      r.status===(last && !answer ? "Dispatched" : "Settled"),"Different stored handoff");
    requireThat((r.boot_id!==rows[0].boot_id)===(last && reopen),"Different recovery owner");
    const committed = t.trace[i];
    const previous = t.calls[i-1];
    const event = i ? previous.kind+"::"+previous.reply.tag : "Init";
    requireThat(committed.event===event && committed.state===plan.calls[i].state &&
      same(committed.active,[r.kind]),"Different decision before handoff");
  }
  if (answer) requireThat(t.trace.at(-1).event===plan.read.kind+"::"+answer.tag &&
    !t.trace.at(-1).active.length,"Missing matching lookup reply");
}

async function replay(db,entry,pair,loss,answer) {
  const reopen = loss==="UncertainCrash";
  const tickets = pair.map(({scope,id,instanceId,args})=>({scope,id,instanceId,args,calls:[],trace:[]}));
  const stop = new Error("Pause after handoff");
  const externals = Object.create(null);
  for (const [service,op] of entry.model.operations) {
    const adapter = externals[service] ??= Object.create(null);
    adapter[op] = (payload,ctx)=>{
      if (!ctx) return; // emit
      const {instanceId,attemptId,claimGen,timeoutMs,safeUntilMs} = ctx;
      const i = tickets.findIndex(t=>t.instanceId===instanceId);
      const t = tickets[i], call = pair[i]?.calls[t?.calls.length];
      const c = call?.request;
      requireThat(c && method(c.kind)===service+"."+op && same(c.payload,payload) &&
        c.attemptId===attemptId && claimGen===1 && c.timeoutMs===timeoutMs && safeUntilMs===null,
        "Different adapter or call arguments");
      const reply = call.reply ?? answer;
      t.calls.push({kind:c.kind,payload,readonly:c.readonly,attemptId,claimGen,timeoutMs,reply,
        ...(reopen && !c.readonly ? {recovered:true} : {})});
      // Leave both write claims dispatched. Only the next service owner
      // can produce UncertainCrash. Never return it from a mock adapter.
      if ((!c.readonly && reopen) || !reply) throw stop;
      return reply;
    };
  }
  const open = ()=>entry.open({db,externals,onTrace({instanceId,eventKind,stateTag,activeOutboxKinds}) {
    tickets.find(t=>t.instanceId===instanceId)?.trace.push({event:eventKind,state:stateTag,active:activeOutboxKinds});
  }});
  let service = open();
  async function pump(interrupt) {
    try {
      const count = await service.step();
      requireThat(!interrupt && count===2,"Expected both tickets in the same pump");
    } catch (e) {
      if (!interrupt || e!==stop) throw e;
    }
  }
  try {
    for (const t of tickets) service.for(t.scope).submit(t.id,t.args);
    for (let i=0;i<pair[0].calls.length-2;i++) await pump(false);
    await pump(reopen);
    if (reopen) {
      await service.close();
      service = open();
    }
    await pump(!answer);
    for (const t of tickets) {
      const ticket = service.for(t.scope).resume(t.id);
      if (answer) t.views = Object.fromEntries(entry.views.map(k=>[k,ticket.status(k)]));
    }
  } finally { await service.close(); }

  const file = new DatabaseSync(db,{readOnly:true});
  try {
    for (const [i,t] of tickets.entries()) confirm(file,t,pair[i],answer,reopen,entry.model.key);
  } finally { file.close(); }
  const [a,b] = tickets.map(t=>t.calls);
  const write = a.at(-2), read = a.at(-1);
  requireThat(tickets[0].instanceId!==tickets[1].instanceId && !write.readonly && read.readonly &&
    write.kind===b.at(-2).kind && !same(write.payload,b.at(-2).payload) && same(read,b.at(-1)),
    "Need different tickets and writes with the same read");
  return {loss,write:write.kind,read:read.kind,answer,tickets};
}

export async function replayTickets(entry,pair,loss,answer) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-tickets-"));
  try { return await replay(join(dir,"desk.db"),entry,pair,loss,answer); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

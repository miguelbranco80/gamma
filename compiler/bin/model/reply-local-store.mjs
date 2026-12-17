// Observe only calls delivered by the real bound Writer. A separate
// connection sees the outstanding row during the nested step and both
// sides of the change once SQLite commits the Writer transaction.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {fingerprint,probeBatch} from "./batch-probe.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {same} from "./load.mjs";
import {Unsupported} from "./recover-local.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

function snapshot(file,p,plan,{slot,claim,image,cut}) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const committed=cut==="committed", count=slot+Number(committed);
    const {machine:m,local,writer:w}=p;
    const binding=db.prepare("SELECT definition FROM local_binding").all();
    check(!db.isTransaction && fingerprint(db)===image && binding.length===1 &&
      same(JSON.parse(binding[0].definition),[m.name,w.machine.name,local.operation,local.reply,m.local.signature]),
      "Different durable image or local binding at "+cut);
    const calls=db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
    const owners=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON instance_id=id").all();
    const writer=owners.find(x=>x.id===plan.batch);
    const row=db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?").get(plan.batch,claim.attemptId);
    check(owners.length===3 && calls.length===2 && writer?.machine_name===w.machine.name &&
      writer.schema_ver===w.machine.version && row?.claim_gen===claim.claimGen && row.kind===claim.kind &&
      claim.instanceId===writer.id && claim.readonly && row.readonly===1 && same(JSON.parse(row.payload_json),claim.payload) &&
      row.status===(committed?"Settled":"Dispatched"),"Wrong Writer or claim at "+cut);
    const tickets=plan.callers.map(({id,path,wait,frame,answer},i)=>{
      const r=calls[i], ticket=owners.find(x=>x.id===id);
      const complete=i<count, expected=complete?frame:path.at(-1).frame;
      check(ticket?.machine_name===m.name && ticket.schema_ver===m.version &&
        ticket.ver===path.length+Number(complete) && ticket.is_terminal===Number(complete) &&
        ticket.next_attempt_id===expected.next && r.caller===id && r.seq===i+1 &&
        r.wait_tag===path.at(-1).frame.state.tag && r.operation===local.operation && r.batch===writer.id &&
        r.attempt_id===wait.attemptId,"Different owner, version or waiting address at "+cut);
      const state=JSON.parse(ticket.state_json), context=JSON.parse(ticket.context_json);
      const subject=JSON.parse(r.subject_json), payload=complete?JSON.parse(r.answer_json):null;
      check(same(state,expected.state) && same(context,expected.context) && (!p.key || context[p.key]===id) &&
        same(wait.subject,subject) && (complete?r.answer_json!==null && same(payload,answer):r.answer_json===null),
        "Different stored task, subject or answer at "+cut);
      return {id,state,context,version:ticket.ver,attemptId:r.attempt_id,subject,payload,complete};
    });
    return {tickets,writerVersion:writer.ver};
  } finally {db.close();}
}

export async function replayLocalDeliveries(p,plan) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-committed-calls-")), file=join(dir,"calls.db");
  const m=p.machine, actual=[], examples=[];
  const machine={...m,
    init(init,alloc,atMs,context,...rest) {
      actual.push(structuredClone({input:{atMs,init},context}));
      return m.init(init,alloc,atMs,context,...rest);
    },
    step(state,event,alloc,atMs,context,...rest) {
      actual.push(structuredClone({prior:state,input:{atMs,event},context}));
      return m.step(state,event,alloc,atMs,context,...rest);
    },
  };
  let before,resuming;
  function observe(hit) {
    const {slot,cut,claim,trace}=hit;
    check(slot===examples.length,"Unexpected local delivery order");
    const after=snapshot(file,p,plan,hit), next=after.tickets[slot];
    if (cut==="verifying") {
      check(!before && !resuming && !next.complete,"Repeated local verification");
      before=after;
      return;
    }
    if (cut==="resuming") {
      check(same(before,after) && !resuming,"Caller change visible before local commit");
      resuming=actual.at(-1);
      return;
    }
    check(cut==="committed" && before && resuming && resuming===actual.at(-1) && next.complete &&
      after.writerVersion===before.writerVersion+1 && same(before.tickets[1-slot],after.tickets[1-slot]),
      "Writer did not commit exactly one caller answer");
    const old=before.tickets[slot], {input,prior,context}=resuming;
    const last=trace.at(-1), local=trace.at(-2);
    check(same(prior,old.state) && same(context,old.context) && same(context,next.context) &&
      same(input.event,{kind:p.local.reply,payload:next.payload}) && input.atMs===0 &&
      local?.event===p.local.reply && local.instanceId===next.id && local.state===next.state.tag &&
      last?.instanceId===plan.batch && last.localReplies===1 && last.replyTo.attemptId===claim.attemptId &&
      last.replyTo.claimGen===claim.claimGen && same(last.answer,next.payload),
      "Different generated delivery or nested transaction");
    const mine=trace.filter(t=>t.instanceId!==plan.batch);
    check(mine.length===actual.length,"Missing actual caller input");
    const inputs=actual.flatMap((s,i)=>mine[i].instanceId===next.id?[s.input]:[]);
    check(same(inputs,[...plan.callers[slot].path.map(s=>s.input),input]),"Different committed caller prefix");
    const state=next.state, views=Object.fromEntries(Object.entries(p.views).map(([k,read])=>[k,read(state)]));
    examples.push({instance:next.id,slot,batch:plan.batch,operation:p.local.operation,subject:next.subject,
      attemptId:next.attemptId,prior,context,input,state,views,inputs,history:trace,
      version:next.version,writer:{digest:p.writer.info.digest,claim,version:after.writerVersion},
      answeredBefore:before.tickets.map(t=>t.complete),answeredAfter:after.tickets.map(t=>t.complete)});
    before=resuming=undefined;
  }
  try {
    const result=await probeBatch({...p,machine},plan,file,observe);
    check(examples.length===2 && !before && !resuming &&
      result.tickets.every((t,i)=>t.id===examples[i].instance && same(t.state,examples[i].state)),
      "Incomplete local delivery history");
    return examples;
  } catch(e) {
    if (e instanceof Unsupported || e instanceof RequestMismatch || e.code) throw e;
    throw new RequestMismatch("Paired replay disagreed · "+e.message);
  } finally {rmSync(dir,{recursive:true,force:true});}
}

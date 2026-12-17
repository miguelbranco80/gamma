// Compare committed paired witnesses with ordinary generated services and
// independent recipients. No capsule, policy fixture or synthetic local send.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import {Recipients} from "../exp4-payments/providers.ts";
import {Archive, EMPTY} from "../exp5-publish/archive.ts";
import {adapters} from "../exp5-publish/adapters.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {localDeliveries} from "../../compiler/bin/model/reply-local-run.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const some=value=>({tag:"Some",value});
const paths=xs=>xs.map(x=>x.path.join("."));
const operation=x=>JSON.stringify([x,"same"]);

function fixture(t,name="payout-v2",edit=s=>s) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-local-replies-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const publish=name==="publish", peer=publish?"indexer":"writer";
  const src=publish?"exp5-publish":"exp4-payments";
  const file=join(dir,"caller.gamma"), writer=join(dir,peer+".gamma");
  const read=n=>readFileSync(join(import.meta.dirname,"..",src,n+".gamma"),"utf8");
  writeFileSync(file,edit(read(name)));
  writeFileSync(writer,read(peer));
  writeFileSync(join(dir,"protocol.gamma"),read("protocol"));
  return {dir,file,writer,db:join(dir,"tickets.db"),run:(digest,peer)=>localDeliveries(gamma,file,digest,peer)};
}

function paired(r,digest,count) {
  assert.equal(r.status,"sampled",r.error);
  assert.equal(r.writer.digest,digest);
  assert.equal(r.examples.length,count);
  assert.equal(r.explored.stores,count-1);
  assert.equal(r.explored.controls,count-2);
  assert.equal(r.explored.deliveries,2*r.explored.stores);
  const base=r.examples.filter(e=>!e.change);
  assert.deepEqual(base.map(e=>e.slot),[0,1]);
  assert.notEqual(base[0].instance,base[1].instance);
  assert.notDeepEqual(base[0].subject,base[1].subject);
  for (const e of r.examples) {
    assert.equal(e.batch,base[0].batch);
    assert.equal(e.instance,base[e.slot].instance);
    assert.equal(e.context.operation,e.instance);
    assert.deepEqual(e.inputs.at(-1),e.input);
    assert.equal(e.inputs.length,e.version);
    assert.deepEqual(e.answeredBefore,[e.slot===1,false]);
    assert.deepEqual(e.answeredAfter,[true,e.slot===1]);
    assert.equal(e.writer.digest,digest);
    assert.equal(e.writer.claim.instanceId,e.batch);
    const [resume,ack]=e.history.slice(-2);
    assert.equal(resume.instanceId,e.instance);
    assert.equal(resume.event,e.input.event.kind);
    assert.equal(ack.instanceId,e.batch);
    assert.equal(ack.localReplies,1);
    assert.equal(ack.replyTo.attemptId,e.writer.claim.attemptId);
    assert.deepEqual(ack.answer,e.input.event.payload);
    if (!e.change) continue;
    assert.equal(e.change.against,e.slot);
    if (e.change.kind==="subject") {
      assert.equal(e.change.subject.length,1);
      assert.equal(e.change.prefix.length,1);
    } else {
      assert.deepEqual(e.prior,base[e.slot].prior);
      assert.deepEqual(e.inputs.slice(0,-1),base[e.slot].inputs.slice(0,-1));
      assert.deepEqual(e.subject,base[e.slot].subject);
      if (e.change.kind==="reply") assert.equal(e.change.writer.length,1);
    }
  }
}

async function drain(service) {
  for (let n=0;n<20;n++) {
    service.flush();
    if (await service.step()===0) return;
  }
  assert.fail("expected the pair to finish");
}

function calls(db) {
  const sql=new DatabaseSync(db,{readOnly:true});
  try {
    return sql.prepare("SELECT * FROM local_calls ORDER BY seq").all().map(r=>({
      caller:r.caller,batch:r.batch,subject:JSON.parse(r.subject_json),answer:JSON.parse(r.answer_json)
    }));
  } finally {sql.close();}
}

for (const name of ["payout","payout-v2"]) test(name+" · two real callers, Writer reads and one-field controls",async t=>{
  const {dir,file,writer,db,run}=fixture(t,name);
  const {bindings:{openPayout},digest}=await compile(gamma,file);
  const {bindings:{writerProgram},digest:linked}=await compile(gamma,writer);
  const report=await run(digest);
  paired(report,linked,6);
  for (const e of report.examples) {
    const {posting,payment}=e.subject, {entry}=e.input.event.payload;
    const evidence={operation:e.instance,posting,entry};
    assert.equal(payment.operation,e.instance);
    assert.equal(e.prior.tag,"Recording");
    assert.equal(e.prior.value.posting,posting);
    assert.deepEqual(e.input.event,{kind:"Ledger.record::Recorded",payload:evidence});
    assert.equal(e.writer.claim.kind,"Storage.watch");
    assert.deepEqual(e.writer.claim.payload,{batch:e.batch,item:e.subject});
    assert.deepEqual(e.state,{tag:"Returned",value:{tag:"Paid",value:evidence}});
    assert.deepEqual(e.views.v1,{status:"Paid",receipt:some(posting)});
    assert.deepEqual(e.views.v2,{...e.views.v1,entry:some(entry)});
    if (e.change?.kind==="reply") {
      assert.deepEqual(paths(e.change.payload),["entry"]);
      assert.deepEqual(paths(e.change.views),["v2.entry.value"]);
    } else if (e.change) {
      assert.equal(e.change.kind,"subject");
      assert.deepEqual(paths(e.change.subject),["posting"]);
      assert.deepEqual(paths(e.change.prefix),["2.event.payload"]);
      assert.deepEqual(paths(e.change.payload),["posting"]);
      assert.deepEqual(paths(e.change.views),["v1.receipt.value","v2.receipt.value"]);
    }
  }

  const bank=new Recipients(join(dir,"bank.db"));
  let allow=false;
  const open=()=>openPayout({db,writer:writerProgram,externals:bank.externals,
    verify:(...args)=>allow && bank.verify(...args)});
  let service=open();
  try {
    for (const [scope,payee,gross] of [["A","Ann",10001],["B","Bob",25331]]) {
      bank.expect(operation(scope),payee,gross);
      service.for(scope).submit("same",{payee,gross,currency:"CHF"});
    }
    await service.step();
    await service.step();
    assert.ok(service.flush());
    await service.step();
    await assert.rejects(service.step(),/Unconfirmed local evidence/);
    assert.deepEqual(calls(db).map(r=>r.answer),[null,null]);
    await service.close();
    allow=true;
    service=open();
    await drain(service);
    const rows=calls(db);
    assert.equal(rows.length,2);
    assert.ok(rows[0].batch && rows[0].batch===rows[1].batch);
    for (const scope of ["A","B"]) {
      const id=operation(scope), posting="bank/"+id, entry="entry/"+id;
      const {subject,answer}=rows.find(r=>r.caller===id);
      assert.equal(subject.payment.operation,id);
      assert.deepEqual(answer,{operation:id,posting,entry});
      const ticket=service.for(scope).resume("same");
      assert.deepEqual(ticket.status("v1"),{status:"Paid",receipt:some(posting)});
      assert.deepEqual(ticket.status("v2"),{status:"Paid",receipt:some(posting),entry:some(entry)});
    }
    assert.equal(bank.calls("write").length,1);
  } finally {await service.close();bank.close();}
});

test("Publisher · both branches on each ticket and two edits against the same Git revision",async t=>{
  const {dir,file,writer,db,run}=fixture(t,"publish");
  const {bindings:{openPublish},digest}=await compile(gamma,file);
  const {bindings:{indexerProgram},digest:linked}=await compile(gamma,writer);
  const report=await run(digest);
  paired(report,linked,8);
  const cases=report.examples;
  assert.deepEqual(cases.filter(e=>!e.change).map(e=>e.views.v1.status),["Published","Conflict"]);
  assert.deepEqual(cases.filter(e=>e.change?.kind==="choice").map(e=>e.views.v1.status),["Conflict","Published"]);
  for (const e of cases) {
    const {change,previous,accepted,revision}=e.input.event.payload;
    assert.deepEqual(e.prior,{tag:"Committing",value:{checked:change.blob}});
    assert.equal(e.input.event.kind,"Catalog.publish::Decided");
    assert.equal(e.writer.claim.kind,"Repository.find");
    assert.deepEqual(e.writer.claim.payload,{edit:e.subject});
    assert.deepEqual(change,e.subject);
    assert.equal(change.operation,e.instance);
    assert.equal(accepted,previous===change.base);
    assert.equal(accepted,previous!==revision);
    const read=e.history.findLast(h=>h.event==="Repository.current::Head");
    assert.equal(read.answer,previous);
    assert.deepEqual(read.issued[0].payload,{edit:change,observed:previous,accept:accepted});
    const status=accepted?"Published":"Conflict";
    assert.deepEqual(e.state,{tag:"Returned",value:{tag:status,value:revision}});
    assert.deepEqual(e.views.v1,{status,revision:some(revision)});
    if (!e.change) continue;
    const [payload,view]={
      subject:[["change.channel"],[]],
      reply:[["revision"],["v1.revision.value"]],
      coupled:[["previous","revision"],["v1.revision.value"]],
      choice:[["previous","accepted"],["v1.status"]],
    }[e.change.kind];
    assert.deepEqual(paths(e.change.payload),payload);
    assert.deepEqual(paths(e.change.views),view);
  }

  const archive=Archive.init(dir);
  const service=openPublish({db,writer:indexerProgram,...adapters(archive)});
  try {
    for (const scope of ["A","B"]) service.for(scope).submit("same",{
      channel:"notes",base:EMPTY,blob:archive.stage(Buffer.from(scope)),
    });
    await drain(service);
    const rows=calls(db), head=archive.head("notes");
    assert.equal(rows.length,2);
    assert.ok(rows[0].batch && rows[0].batch===rows[1].batch);
    assert.notEqual(head,EMPTY);
    assert.equal(archive.read("notes").toString(),JSON.parse(rows[0].caller)[0]);
    for (const [i,{subject,caller,answer}] of rows.entries()) {
      assert.equal(subject.operation,caller);
      assert.deepEqual(answer,archive.find(subject));
      assert.deepEqual(answer,{change:subject,previous:i?head:EMPTY,accepted:i===0,revision:head});
      const ticket=service.for(JSON.parse(caller)[0]).resume("same");
      assert.deepEqual(ticket.status("v1"),{status:i?"Conflict":"Published",revision:some(head)});
    }
  } finally {await service.close();}
});

test("a miswired view hides the entry-only change and keeps both tickets distinct",async t=>{
  const {file,run,writer}=fixture(t);
  const {digest}=await compile(gamma,file);
  const source=readFileSync(file,"utf8");
  writeFileSync(file,source.replace("entry: Some(r.entry)","entry: Some(r.posting)"));
  const stale=await run(digest);
  assert.equal(stale.status,"unverified");
  assert.deepEqual(stale.examples,[]);
  const {digest:changed}=await compile(gamma,file);
  const r=await run(changed,writer);
  assert.equal(r.status,"sampled",r.error);
  assert.ok(r.examples.length>=2 && !r.examples.some(e=>e.change?.kind==="reply"));
  assert.equal(r.examples.filter(e=>e.change?.kind==="hidden").length,2);
  for (const e of r.examples) {
    assert.equal(e.views.v2.entry.value,e.subject.posting);
    assert.notEqual(e.views.v2.entry.value,e.input.event.payload.entry);
    assert.deepEqual(e.state.value.value,e.input.event.payload);
  }
});

test("explicitly linked Writer identity survives ambiguous discovery, incorrect peer and source changes",async t=>{
  const {dir,file,writer,run}=fixture(t);
  const {digest}=await compile(gamma,file);
  const source=readFileSync(writer,"utf8"), other=join(dir,"also.gamma");
  writeFileSync(other,source);
  for (const peer of [undefined,file]) {
    const r=await run(digest,peer);
    assert.equal(r.status,"unverified");
    assert.deepEqual(r.examples,[]);
  }
  const a=await run(digest,writer);
  assert.equal(a.status,"sampled",a.error);
  writeFileSync(other,source.replaceAll("timeout: 5s","timeout: 6s"));
  const b=await run(digest,other);
  assert.equal(b.status,"sampled",b.error);
  assert.notEqual(a.writer.digest,b.writer.digest);
  assert.equal(a.digest,b.digest);
  assert.ok(b.examples.every(e=>e.writer.digest===b.writer.digest && e.writer.claim.timeoutMs===6000));
  assert.ok(a.examples.every(e=>e.writer.claim.timeoutMs===5000));
});

test("a changed host answer, binding, owner or sibling at commit retires all local examples",async t=>{
  const {file,run}=fixture(t);
  const {digest}=await compile(gamma,file);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let command,delivered;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    // Corrupt only the first nested commit of the first control. A whole
    // clean paired replay has already been observed and must be discarded.
    if (args[2].kind==="Storage.watch::Confirmed" && ++delivered===3) this.db.exec(command);
    return result;
  });
  for (command of [
    "UPDATE local_calls SET answer_json=json_set(answer_json,'$.entry','wrong') WHERE seq=1",
    "UPDATE local_binding SET definition='[]'",
    "UPDATE machine_owners SET machine_name='wrong' WHERE instance_id=(SELECT caller FROM local_calls WHERE seq=1)",
    "UPDATE envelopes SET state_json=json_set(state_json,'$.value.posting','wrong') WHERE id=(SELECT caller FROM local_calls WHERE seq=2)",
  ]) {
    delivered=0;
    const r=await run(digest);
    assert.equal(delivered,3,r.error);
    assert.equal(r.explored.stores,1,r.error);
    assert.equal(r.status,"disagreement",r.error);
    assert.deepEqual(r.examples,[]);
  }
});

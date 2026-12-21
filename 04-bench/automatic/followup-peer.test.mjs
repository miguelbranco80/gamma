import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {test} from "node:test";
import {ContractError,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedFollowups,followupAdmission,followupLines} from "../../compiler/bin/model/followup-admission.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {gamma,source} from "./remote-peer-audit.mjs";

const json=x=>JSON.parse(JSON.stringify(x));
const read=file=>readFileSync(file,"utf8");
const publish=read(source("publish")), indexer=read(source("indexer"));
const protocol=read(join(dirname(source("publish")),"protocol.gamma"));
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000}).trim().split("\n");
const sources=new Map();

function scratch(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-assigned-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function pair(t,{task=publish,writer=indexer,types=protocol}={}) {
  const dir=scratch(t);
  const files={task:join(dir,"publish.gamma"),writer:join(dir,"indexer.gamma")};
  writeFileSync(files.task,task);
  writeFileSync(files.writer,writer);
  writeFileSync(join(dir,"protocol.gamma"),types);
  return files;
}

async function baseline(file) {
  if (!sources.has(file)) sources.set(file,json(await remoteRules(gamma,file)));
  return structuredClone(sources.get(file));
}

async function inspect(t,file,peer) {
  const dir=scratch(t),remote=peer?json(await remoteRules(gamma,file,undefined,undefined,undefined,peer)):await baseline(file);
  const {digest}=remote;
  const report=json(await followupAdmission(gamma,file,digest,dir,remote,peer));
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedFollowups(report,digest);
  assert.equal(rows.length,report.rows.filter(r=>r.status==="proved").length);
  const {coverage}=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
  const plan=JSON.parse(execFileSync(gamma,["__request-plan",file],{maxBuffer:16<<20}));
  assert.ok(!plan.checks.some(c=>c.operation===rows[0]?.peer.operation));
  for (const r of rows) {
    const [state,event,line,,,exits]=coverage[r.handler];
    assert.deepEqual([state,event,line],[r.state,r.event,r.line]);
    assert.deepEqual(exits.flatMap(x=>x[3].map(([op,,line])=>[op,line])),r.sites.map(s=>[s.operation,s.line]));
    for (const site of r.sites) {
      const checks=site.local?plan.localRequests:plan.checks;
      const q=checks.find(c=>c.operation===site.operation && c.reply===null).query;
      assert.deepEqual(site.linked,q.variables.map(v=>v.field));
    }
    const proof=read(join(dir,r.proof.file));
    assert.equal(hash(proof),r.proof.digest);
    assert.deepEqual(solve(proof),r.proof.expected);
    const prefix=proof.split("; SQLite exit")[0];
    assert.deepEqual(solve(prefix),[...r.assigned?["sat","unsat"]:[],"unsat",...r.sites.map(()=>"sat"),"unsat"]);
    if (r.assigned) assert.equal(solve(prefix.replace(/^\(define-fun source .*$/m,"(define-fun source () Bool true)")).at(-1),"sat");
  }
  return {report,rows,remote,digest};
}

test("all six direct-guard peer handlers have independent proofs and fresh assignments",async t=>{
  const payout=await inspect(t,source("payout-v2"));
  assert.deepEqual(payout.rows.map(r=>r.event),["Approvals.check::Granted","Bank.lookup::Found",
    "Bank.lookup::NotFound","Bank.post::Posted"]);
  for (const r of payout.rows) {
    const {commands:[cmd],handoff,context,inputs}=r.examples[0], {operation,gross,payee,currency}=context;
    const fee=Math.trunc(gross/100), order={operation,payee,currency,gross,fee,net:gross-fee};
    if (cmd.kind==="call") {
      assert.deepEqual(cmd.subject,{payment:order,posting:inputs.at(-1).event.payload});
      assert.deepEqual(handoff.request.payload,{batch:handoff.batch,head:cmd.subject,tail:{tag:"None"}});
      assert.equal(handoff.request.kind,"Storage.write");
      assert.equal(handoff.owner,operation);
      assert.equal(handoff.wait,"Recording");
      assert.equal(cmd.operation,"Ledger.record");
      assert.equal(cmd.status,undefined);
    } else {
      assert.equal(handoff,undefined);
      assert.deepEqual(cmd.payload.order,order);
    }
  }
  const task=await inspect(t,source("publish")),writer=await inspect(t,source("indexer"));
  const [a]=task.rows,[b]=writer.rows;
  assert.equal(a.peer.writer,writer.digest);
  assert.equal(b.peer.task,task.digest);
  assert.deepEqual(a.reply.requests.map(x=>x.event),[null,"Objects.inspect::TimedOut"]);
  assert.deepEqual(a.examples[0].handoff.request.payload.edit,a.examples[0].context);
  assert.deepEqual(b.sites[0].rules.map(g=>g.name),["write_queued","compare_base"]);
  assert.equal(b.assigned.advances,2); // One reply site with both tail alternatives.
  assert.deepEqual(b.examples.map(e=>e.commands[0].payload.accept),[true,false]);
  for (const e of b.examples) {
    const {edit,observed,accept}=e.commands[0].payload;
    assert.deepEqual(edit,e.assigned[0].subject);
    assert.deepEqual(edit,e.queue.head);
    assert.equal(accept,edit.base===observed);
  }
  for (const [result,mutate] of [[writer,r=>r.assigned.aliases.Reading.pop()],[writer,r=>r.proof.expected.shift()],
    [writer,r=>r.examples[0].queue.head.blob="changed"],[task,r=>delete r.examples[0].handoff],
    [task,r=>r.peer.writer="other"],[task,r=>r.sites[0].linked.pop()]]) {
    const report=json(result.report);
    mutate(report.rows[0]);
    assert.deepEqual(followupLines(report,result.digest),[]);
  }
});

async function ordinary(file) {
  return (await enforcedProgram(gamma,file,await enforcedProgram(gamma,file))).machine;
}

// A deliberately independent oracle. Use different caller IDs, channel
// names, revisions and blobs. On refusal compare every durable row.
async function bound(t,files,approve=true) {
  const task=await ordinary(files.task), writer=await ordinary(files.writer);
  const dbPath=join(scratch(t),"pair.db");
  let store,binding;
  function open(bootId) {
    store?.close();
    store=new SqliteGammaStore({dbPath,bootId,nowMs:()=>111});
    binding=store.linkWriter(task,writer,(subject,value)=>approve && subject.operation===value.change.operation);
  }
  open("first");
  t.after(()=>store.close());
  const image=()=>["outbox","local_calls","local_binding","envelopes","machine_owners","consumed_events","timers","deferred_inbox"]
    .map(name=>store.db.prepare("SELECT * FROM "+name+" ORDER BY rowid").all());
  function claim(m,id) {
    const [cmd,extra]=store.claimPendingOutbox(id,111,m.protocol.command);
    assert.ok(cmd && !extra);
    const {kind,attemptId,claimGen}=cmd;
    return {cmd,answer:(tag,payload)=>store.dispatchEvent(m,id,{kind:kind+"::"+tag,attemptId,claimGen,
      ...payload!==undefined && {payload}})};
  }
  function submit(operation,blob="blob/"+operation) {
    const edit={operation,channel:"channel/"+operation,base:"base/"+operation,blob};
    store.createInstance(task,operation,edit);
    const {cmd,answer}=claim(task,operation);
    assert.deepEqual(cmd.payload,{blob});
    return {edit,answer:x=>answer("Present",x)};
  }
  function batch(...ids) {
    const edits=ids.map(id=>{
      const {edit,answer}=submit(id);
      answer(edit.blob);
      return edit;
    });
    const id=binding.flush();
    assert.ok(id);
    const rows=store.db.prepare("SELECT * FROM local_calls WHERE batch=? ORDER BY seq").all(id);
    assert.deepEqual(rows.map(r=>[r.caller,r.attempt_id,JSON.parse(r.subject_json),r.answer_json]),
      edits.map(e=>[e.operation,2,e,null]));
    return {edits,next:()=>claim(writer,id)};
  }
  function rollback(f,why) {
    const before=image();
    assert.throws(f,why);
    assert.deepEqual(image(),before);
  }
  return {submit,batch,rollback,open,
    start(id,args) { store.createInstance(task,id,args); return ()=>claim(task,id); },
    flush() { const id=binding.flush(); return ()=>claim(writer,id); }};
}

test("after a real two-item assignment, retry and advance, the current head changes",async t=>{
  const files=pair(t,{types:protocol.replace("publish(change:","publish(document:")});
  const task=await inspect(t,files.task,files.writer);
  assert.equal(task.rows[0].peer.selection,"explicit");
  assert.ok(task.rows[0].sites[0].linked.includes("request.document.blob"));
  const db=await bound(t,files),{edits:[first,second],next}=db.batch("first","second");
  next().answer("Head",first.base);
  const retry=next();
  assert.deepEqual(retry.cmd.payload,{edit:first,observed:first.base,accept:true});
  retry.answer("Moved");
  next().answer("Head",first.base);
  next().answer("Stored");
  next().answer("Known",{change:first,accepted:true,previous:first.base,revision:"rev1"});
  db.open("second");
  const moved=next();
  assert.deepEqual(moved.cmd.payload,{edit:second});
  moved.answer("Head","rev1");
  assert.deepEqual(next().cmd.payload,{edit:second,observed:"rev1",accept:false});
  const changed=indexer.replace("accept == (edit.base == observed)","accept != (edit.base == observed)");
  writeFileSync(files.writer,changed);
  const stale=await followupAdmission(gamma,files.task,task.digest,undefined,task.remote,files.writer);
  assert.deepEqual(checkedFollowups(stale,task.digest),[]);
  assert.match(stale.rows[0].reason,/selection/);
});

test("weakening an incoming echo or refining only a local subject can block a real follow-up",async t=>{
  const rare="rare-☕";
  for (const refined of [false,true]) {
    const files=pair(t,refined?{types:protocol.replace("type Change {",'type Digest = String where self != "rare-☕"\ntype Change {')
      .replace("blob: String","blob: Digest")}:{task:publish.replace("found == requested",'found == requested || found == "rare-☕"')});
    const {rows,remote,report}=await inspect(t,files.task);
    assert.deepEqual(rows,[]);
    assert.equal(remote.rows.find(r=>r.event==="Objects.inspect::Present").status,"proved");
    assert.match(report.rows[0].reason,/failed payload check or guard/);
    const db=await bound(t,files), {answer}=db.submit("mine",refined?rare:"intended");
    db.rollback(()=>answer(rare),refined?RefinementError:e=>e instanceof ContractError && /original_edit/.test(e.message));
  }
});

test("one observed head is insufficient for a conditional comparison, two assigned tickets or a stale retry",async t=>{
  const cases=[
    indexer.replace("accept == (edit.base == observed)",'accept == (edit.base == observed) && observed != "rare-☕"'),
    indexer.replace("write_queued on Repository.apply(edit, observed, accept) from Catalog.publish(first) => edit == first",
      "write_queued on Repository.apply(edit, observed, accept) from Catalog.publish(first, second) => "+
      "edit == first && match second { None => true Some(next) => next.channel == edit.channel }"),
    indexer.replace("enter Reading { head: s.head, tail: s.tail }",
      "enter Reading { head: Change { operation: s.head.operation, channel: s.head.channel, base: s.head.base, blob: s.head.channel }, tail: s.tail }")
  ];
  for (const [i,writer] of cases.entries()) {
    const files=pair(t,{writer}),{rows,remote,report}=await inspect(t,files.writer);
    assert.equal(remote.rows.find(r=>r.event==="Repository.current::Head")?.status,"proved");
    assert.ok(!rows.some(r=>r.event==="Repository.current::Head"));
    assert.match(report.rows.find(r=>r.event==="Repository.current::Head").reason,
      i===2?/preserve assigned subjects/:/failed payload check or guard/);
    const db=await bound(t,files),{next}=db.batch("one","two");
    if (i===2) { next().answer("Head","base/one"); next().answer("Moved"); }
    const {answer}=next();
    db.rollback(()=>answer("Head","rare-☕"),i===0?/compare_base/:/write_queued/);
  }
});

test("a supported retry is distinct from a decision answering and advancing the queue",async t=>{
  const files=pair(t,{writer:indexer.replace("  enforce write_queued",
    "  enforce self_check on Repository.current(edit) => edit == edit\n  enforce write_queued")});
  const {report,rows}=await inspect(t,files.writer);
  assert.ok(rows.some(x=>x.event==="Repository.apply::Moved"));
  const advanced=report.rows.find(r=>r.event==="Repository.find::Known");
  assert.equal(advanced.status,"proved");
  assert.equal(advanced.sites[0].advances,true);
  assert.equal(rows.find(x=>x.event==="Repository.apply::Moved").sites[0].advances,undefined);
  const stale=await baseline(files.writer);
  stale.rows.find(r=>r.event==="Repository.current::Head").examples[0].assigned.pop();
  const invalid=await followupAdmission(gamma,files.writer,stale.digest,undefined,stale);
  assert.equal(invalid.status,"unverified");
  assert.deepEqual(checkedFollowups(invalid,stale.digest),[]);
});

for (const mode of ["exchange","prefix","handoff","assignment validator","retained ticket"])
test("lose all credit for a changed "+mode,async t=>{
  const w=mode==="prefix" || mode==="retained ticket", file=source(w?"indexer":"publish");
  const remote=await baseline(file), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent, bind=proto.linkWriter;
  let hits=0;
  if (mode==="assignment validator") t.mock.method(proto,"linkWriter",function(task,...args) {
    const exchange=(op,...rest)=>{
      if (op==="Catalog.publish") { hits++; return; }
      return task.protocol.exchange(op,...rest);
    };
    return bind.call(this,{...task,protocol:{...task.protocol,exchange}},...args);
  });
  else if (mode==="handoff") t.mock.method(proto,"linkWriter",function(...args) {
    const linked=bind.apply(this,args);
    return {flush:()=>{
      const batch=linked.flush();
      hits+=this.db.prepare("UPDATE local_calls SET attempt_id=attempt_id+1 WHERE batch IS NOT NULL").run().changes;
      return batch;
    }};
  });
  else t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    if (event.kind!==(w?"Repository.current::Head":"Objects.inspect::Present")) return dispatch.call(this,m,id,event,...args);
    hits++;
    const protocol={...m.protocol};
    if (mode==="exchange") protocol.exchange=()=>{};
    // Same head and successful validator, but a different tail.
    if (mode==="prefix") protocol.decision=(v,s,c,q)=>m.protocol.decision(v,s,c,
      {...q,tail:{tag:"Some",value:q.head}});
    const result=dispatch.call(this,{...m,protocol},id,event,...args);
    if (mode==="retained ticket") this.db.prepare("UPDATE local_calls SET subject_json='{}' WHERE batch IS NOT NULL").run();
    return result;
  });
  const report=await followupAdmission(gamma,file,remote.digest,undefined,remote);
  assert.ok(hits>0);
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,["exchange","prefix","assignment validator"].includes(mode)?/validation/:/assignment|ticket|subject/);
  assert.deepEqual(checkedFollowups(report,remote.digest),[]);
});

test("the six queue-only handlers include a retry and two advances to a real second caller",async t=>{
  const payments=await inspect(t,source("writer")), publication=await inspect(t,source("indexer"));
  assert.deepEqual(payments.rows.map(x=>x.event),["Storage.write::Submitted","Storage.watch::Confirmed"]);
  assert.deepEqual(publication.rows.map(x=>x.event),["Repository.current::Head","Repository.apply::Moved",
    "Repository.apply::Stored","Repository.find::Known","Repository.find::Absent"]);
  const [posted,confirmed]=payments.rows,known=publication.rows.find(r=>r.event==="Repository.find::Known");
  assert.deepEqual(confirmed.requests,[1,0,1]);
  assert.deepEqual(known.requests,[1,0]);
  assert.deepEqual(confirmed.sites.map(s=>!!s.advances),[true,false]);
  assert.ok(posted.sites[0].linked.includes("queue.tail.#Some.payment.net"));
  assert.ok(confirmed.examples.some(e=>!e.remaining && e.index===2));
  for (const r of [known,confirmed]) {
    const e=r.examples.find(x=>x.remaining);
    assert.equal(e.resumed.owner,e.assigned[0].owner);
    assert.equal(e.resumed.attemptId,e.assigned[0].attemptId);
    assert.deepEqual(e.resumed.answer,e.inputs.at(-1).event.payload);
    assert.notEqual(e.assigned[0].owner,e.assigned[1].owner);
    assert.deepEqual(e.remaining.head,e.assigned[1].subject);
    assert.deepEqual(e.remaining.tail,{tag:"None"});
    assert.deepEqual(e.commands[0].payload[r===known?"edit":"item"],e.remaining.head);
    assert.notDeepEqual(e.remaining.head,e.queue.head);
  }
  for (const mutate of [e=>delete e.resumed,e=>e.remaining.head=e.queue.head,
    e=>e.resumed.owner=e.assigned[1].owner,e=>e.assigned.reverse()]) {
    const report=json(payments.report);
    mutate(report.rows[1].examples.find(e=>e.remaining));
    assert.deepEqual(checkedFollowups(report,report.digest),[]);
  }
});

const knownEvent="Repository.find::Known";
const waiting=(db,...ids)=>{
  const {edits:[first],next}=db.batch(...ids);
  next().answer("Head",first.base);
  next().answer("Stored");
  const {answer}=next();
  return ()=>answer("Known",{change:first,accepted:true,previous:first.base,revision:"rev1"});
};

test("a rejected second subject rolls back both calls, even with passing samples",async t=>{
  const writer=indexer.replace("from Catalog.publish(first) => edit == first",
    'from Catalog.publish(first) => edit == first && edit.blob != "blob/two"');
  const files=pair(t,{writer}),{remote,report,rows}=await inspect(t,files.writer);
  assert.equal(remote.rows.find(r=>r.event===knownEvent).status,"proved");
  assert.match(report.rows.find(r=>r.event===knownEvent).reason,/failed payload check or guard/);
  assert.ok(!rows.some(r=>r.event===knownEvent));
  const db=await bound(t,files);
  db.rollback(waiting(db,"one","two"),/read_queued/);
});

test("a fabricated saved tail cannot justify sending after answering a lone caller",async t=>{
  const writer=indexer.replace("enter Looking { head: s.head, tail: s.tail }",
    'enter Looking { head: s.head, tail: if s.head.blob == "blob/one" { Some(s.head) } else { s.tail } }');
  const files=pair(t,{writer}),{remote,report,rows}=await inspect(t,files.writer);
  assert.equal(remote.rows.find(r=>r.event===knownEvent).status,"proved");
  assert.match(report.rows.find(r=>r.event===knownEvent).reason,/preserve assigned subjects/);
  assert.deepEqual(rows,[]);
  const db=await bound(t,files);
  db.rollback(waiting(db,"one"),/read_queued|queue|assignment/i);
});

test("a numeric guard on a real second payment is checked before settling the first",async t=>{
  const dir=scratch(t),files={task:join(dir,"payout.gamma"),writer:join(dir,"writer.gamma")};
  writeFileSync(files.task,read(source("payout-v2")));
  writeFileSync(join(dir,"protocol.gamma"),read(join(dirname(source("writer")),"protocol.gamma")));
  writeFileSync(files.writer,read(source("writer")).replace("id == batch && item == first",
    "id == batch && item == first && item.payment.gross != 9973"));
  const {rows,report,remote}=await inspect(t,files.writer);
  assert.deepEqual(rows,[]);
  assert.equal(report.rows.length,2);
  for (const row of report.rows) {
    assert.equal(remote.rows.find(r=>r.event===row.event).status,"proved");
    assert.match(row.reason,/failed payload check or guard/);
  }
  const db=await bound(t,files,false);
  for (const [operation,gross] of [["first",1123],["second",9973]]) {
    const next=db.start(operation,{operation,gross,payee:"merchant/"+operation,currency:"CHF"});
    next().answer("Granted","permit");
    next().answer("Posted","posting/"+operation);
  }
  const next=db.flush(), write=next();
  assert.equal(write.cmd.payload.tail.value.payment.gross,9973);
  write.answer("Submitted");
  const watch=next();
  assert.equal(watch.cmd.payload.item.payment.gross,1123);
  db.rollback(()=>watch.answer("Confirmed",{operation:"first",posting:"posting/first",entry:"sealed"}),/queued_item/);
});

test("proof of request admission survives an independent verifier veto, but the transaction does not",async t=>{
  const files=pair(t),{rows}=await inspect(t,files.writer);
  assert.ok(rows.find(r=>r.event===knownEvent).sites[0].advances);
  const db=await bound(t,files,false);
  db.rollback(waiting(db,"one","two"),/Unconfirmed local evidence/);
});

test("a queue guard requiring an unsupported append stays open",async t=>{
  const writer=indexer.replace("from Catalog.publish(first) => edit == first",
    "from Catalog.publish(first) => edit == first && edit.blob + edit.base == first.blob + first.base");
  const files=pair(t,{writer}),{remote,report,rows}=await inspect(t,files.writer);
  assert.equal(remote.rows.find(r=>r.event===knownEvent).status,"proved");
  assert.match(report.rows.find(r=>r.event===knownEvent).reason,/Unsupported.*guard/);
  assert.ok(!rows.some(r=>r.event===knownEvent));
});

for (const fault of ["old prefix","nested exchange","stored answer"]) test("a changed "+fault+" invalidates advancement",async t=>{
  const file=source("indexer"),remote=await baseline(file),proto=SqliteGammaStore.prototype;
  const {linkWriter,dispatchEvent}=proto;
  let hits=0;
  if (fault==="nested exchange") t.mock.method(proto,"linkWriter",function(task,...args) {
    const exchange=(op,request,context,result,...rest)=>{
      if (op==="Catalog.publish" && result) { hits++; return; }
      return task.protocol.exchange(op,request,context,result,...rest);
    };
    return linkWriter.call(this,{...task,protocol:{...task.protocol,exchange}},...args);
  });
  else t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    if (event.kind!==knownEvent) return dispatchEvent.call(this,m,id,event,...args);
    const protocol={...m.protocol};
    if (fault==="old prefix") protocol.decision=(v,s,c,q)=>{
      hits++;
      return m.protocol.decision(v,s,c,{...q,head:event.payload.change});
    };
    const r=dispatchEvent.call(this,{...m,protocol},id,event,...args);
    if (fault==="stored answer")
      hits+=this.db.prepare("UPDATE local_calls SET answer_json='{}' WHERE answer_json IS NOT NULL").run().changes;
    return r;
  });
  const report=await followupAdmission(gamma,file,remote.digest,undefined,remote);
  assert.ok(hits>0);
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/read_queued|nested caller validation|nested answer/);
  assert.deepEqual(checkedFollowups(report,remote.digest),[]);
});

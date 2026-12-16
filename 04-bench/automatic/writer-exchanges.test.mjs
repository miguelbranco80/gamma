import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { stripped } from "./bare.mjs";
import { quote } from "./exchange-cases.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const file = name => resolve(import.meta.dirname,"../exp5-publish",name + ".gamma");
const read = name => readFileSync(file(name),"utf8");
const decision = r => r.rows.find(x => x.scope === "same-decision");
const check = (entry, options) => exchanges(gamma,entry,undefined,undefined,options);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-writer-exchanges-"));
  t.after(() => rmSync(dir,{ recursive:true, force:true }));
  function save(name,source) {
    const path = join(dir,name+".gamma");
    writeFileSync(path,source);
    return path;
  }
  save("protocol",read("protocol"));
  return { dir,save };
}

// Independent public-store replay. Start only the task. The real flush
// must reconstruct the batch, queue position, caller and request bodies.
function confirm(task, writer, side) {
  const s = new SqliteGammaStore({ dbPath:":memory:", bootId:"independent", nowMs:() => 0 });
  try {
    const q = s.linkWriter(task,writer,assert.fail);
    const { trace, waiting } = side.caller;
    const { instance:id, args } = trace[0];
    const claim = (m,k) => {
      const claims = s.claimPendingOutbox(k,0,m.protocol.command);
      assert.equal(claims.length,1);
      return claims[0];
    };
    const dispatch = (m,k,e) => {
      const result = s.dispatchEvent(m,k,e);
      assert.ok(result.accepted && !result.duplicate && !result.deferred);
    };
    s.createInstance(task,id,args);
    for (const { request,reply,event } of trace.slice(1)) {
      assert.deepEqual(claim(task,id),request);
      dispatch(task,id,{kind:event,attemptId:request.attemptId,claimGen:request.claimGen,payload:reply.value});
    }
    assert.equal(s.getState(id).state.tag,waiting.wait_tag);
    const batch = q.flush();
    const live = () => ({...s.db.prepare("SELECT * FROM local_calls WHERE caller=?").get(id)});
    assert.deepEqual(live(),waiting);
    assert.equal(batch,waiting.batch);
    assert.deepEqual(side.inputs[0].init,{batch,head:JSON.parse(waiting.subject_json),tail:{tag:"None"}});
    const calls = [];
    for (const { event,atMs } of side.inputs.slice(1)) {
      const c = claim(writer,batch);
      assert.equal(atMs,0);
      assert.equal(c.attemptId,event.attemptId);
      assert.equal(c.claimGen,event.claimGen);
      assert.ok(event.kind.startsWith(c.kind+"::"));
      calls.push({...c,atMs});
      dispatch(writer,batch,event);
    }
    assert.deepEqual(calls.splice(side.anchor-1,1),[side.request]);
    assert.deepEqual(calls,side.others);
    assert.deepEqual(side.inputs[side.anchor].event,side.answer);
    assert.deepEqual({...claim(writer,batch),atMs:0},side.write);
    assert.deepEqual(live(),waiting);
    assert.equal(waiting.answer_json,null);
    const rows = s.db.prepare("SELECT * FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(batch);
    assert.deepEqual(rows.map(r=>r.status),[...calls.map(()=>"Settled"),"Settled","Dispatched"]);
    assert.deepEqual(JSON.parse(rows.at(-1).payload_json),side.write.payload);
  } finally { s.close(); }
}

// Reconstruct both tasks through public operations. This verifier is
// independent of the sampler. A lookup can return a conflict only if
// the first write actually recorded it at the observed head.
function confirmBatch(task,writer,side) {
  const { caller,continuation:{second,resumed,rows} } = side;
  const firstId = caller.trace[0].instance, secondId = second.trace[0].instance;
  assert.notEqual(firstId,secondId);
  const journal = new Map(), validated = [], events = [];
  let now = 0;
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"paired",nowMs:()=>now,onTrace:t=>events.push(t)});
  try {
    const q = s.linkWriter(task,writer,(subject,value) => {
      assert.equal(subject.operation,firstId);
      assert.deepEqual(value,journal.get(firstId));
      assert.deepEqual(value.change,subject);
      validated.push(subject.operation);
      return true;
    });
    const take = (m,id) => {
      const batch = s.claimPendingOutbox(id,now,m.protocol.command);
      assert.equal(batch.length,1);
      return batch[0];
    };
    const deliver = (m,id,request,tag,value) => {
      const result = s.dispatchEvent(m,id,{kind:request.kind+"::"+tag,
        attemptId:request.attemptId,claimGen:request.claimGen,payload:value});
      assert.ok(result.accepted && !result.duplicate && !result.deferred);
    };
    for (const {trace,waiting} of [caller,second]) {
      assert.equal(trace.length,2);
      const [{instance,args},{request,reply}] = trace;
      assert.equal(instance,args.operation);
      s.createInstance(task,instance,args);
      assert.deepEqual(take(task,instance),request);
      assert.equal(request.payload.blob,args.blob);
      assert.deepEqual(reply,{tag:"Present",value:args.blob});
      deliver(task,instance,request,"Present",args.blob);
      assert.equal(s.getState(instance).state.tag,waiting.wait_tag);
    }
    const calls = () => s.db.prepare("SELECT * FROM local_calls ORDER BY seq").all().map(r=>({...r}));
    const batch = q.flush();
    assert.deepEqual(calls(),[caller.waiting,second.waiting]);
    const [head,tail] = calls().map(r=>JSON.parse(r.subject_json));
    assert.deepEqual(side.inputs[0],{atMs:0,init:{batch,head,tail:{tag:"Some",value:tail}}});
    const claimed = [];
    const ask = kind => {
      const c = take(writer,batch);
      assert.equal(c.kind,"Repository."+kind);
      claimed.push({...c,atMs:now});
      return c;
    };
    let c = ask("current");
    assert.deepEqual(c.payload.edit,head);
    let at = 1;
    const retry = side.inputs[2].event.kind;
    if (retry !== "Repository.apply::Stored") {
      assert.ok(["Repository.apply::Moved","Repository.apply::TimedOut"].includes(retry));
      const earlier = side.inputs[at++].event.payload;
      deliver(writer,batch,c,"Head",earlier);
      c = ask("apply");
      assert.deepEqual(c.payload,{edit:head,observed:earlier,accept:head.base===earlier});
      assert.equal(c.attemptId,side.inputs[at].event.attemptId);
      if (retry.endsWith("TimedOut")) now += c.timeoutMs;
      assert.equal(side.inputs[at++].atMs,now);
      deliver(writer,batch,c,retry.split("::")[1]);
      if (retry.endsWith("TimedOut")) {
        c = ask("find");
        assert.equal(journal.has(c.payload.edit.operation),false);
        assert.equal(side.inputs[at++].event.kind,"Repository.find::Absent");
        deliver(writer,batch,c,"Absent");
      }
      c = ask("current");
      assert.deepEqual(c.payload.edit,head);
    }
    const observed = side.inputs[at++].event.payload;
    deliver(writer,batch,c,"Head",observed);
    c = ask("apply");
    assert.deepEqual(c.payload,{edit:head,observed,accept:head.base===observed});
    assert.equal(c.payload.accept,false);
    const receipt = {change:head,previous:observed,accepted:false,revision:observed};
    assert.equal(side.inputs[at++].event.kind,"Repository.apply::Stored");
    journal.set(head.operation,receipt);
    deliver(writer,batch,c,"Stored");
    c = ask("find");
    assert.deepEqual(c.payload.edit,head);
    assert.deepEqual(side.inputs[at++].event.payload,journal.get(c.payload.edit.operation));
    deliver(writer,batch,c,"Known",journal.get(c.payload.edit.operation));
    assert.deepEqual(validated,[firstId]);
    assert.deepEqual(events.filter(e=>e.eventKind==="Catalog.publish::Decided").map(e=>e.instanceId),[firstId]);
    assert.equal(resumed.atMs,now);
    assert.equal(resumed.requestAttempt,c.attemptId);
    assert.equal(resumed.instance,firstId);
    assert.deepEqual(resumed.event,{kind:"Catalog.publish::Decided",payload:receipt});
    assert.deepEqual(resumed.state,{tag:"Returned",value:{tag:"Conflict",value:observed}});
    assert.deepEqual(s.getState(firstId).state,resumed.state);
    assert.equal(s.getState(firstId).version,resumed.committedVersion);
    assert.equal(s.getState(secondId).state.tag,second.waiting.wait_tag);
    assert.deepEqual(calls(),rows);
    assert.deepEqual(calls()[0],{...caller.waiting,answer_json:JSON.stringify(receipt)});
    assert.deepEqual(calls()[1],second.waiting);
    // The channel may move between calls. The first decision remains
    // immutable. Only the second task still owns an outstanding entry.
    c = ask("current");
    assert.deepEqual(c.payload.edit,tail);
    const next = side.inputs[at++].event.payload;
    assert.equal(side.inputs.length,at);
    deliver(writer,batch,c,"Head",next);
    c = ask("apply");
    assert.deepEqual(c.payload,{edit:tail,observed:next,accept:tail.base===next});
    assert.deepEqual(claimed.pop(),side.write);
    assert.deepEqual(claimed.splice(side.anchor-1,1),[side.request]);
    assert.deepEqual(claimed,side.others);
    assert.deepEqual(side.inputs[side.anchor].event,side.answer);
    assert.deepEqual(calls(),rows);
    assert.deepEqual(s.db.prepare("SELECT status FROM outbox WHERE instance_id=? ORDER BY attempt_id")
      .all(batch).map(r=>r.status),[...side.inputs.slice(1).map(()=>"Settled"),"Dispatched"]);
  } finally { s.close(); }
}

test("one live queued call fixes the immediate write, while a later head can change the next write", async t => {
  const { dir } = fixture(t);
  const r = await exchanges(gamma,file("indexer"),undefined,dir);
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.program.local.task.program,"Publish");
  assert.equal(r.program.local.selection,"unique");
  const cert = join(dir,"exchanges.smt2");
  assert.equal(hash(readFileSync(cert)),r.proof.digest);
  const z = spawnSync("z3",["-smt2",cert],{encoding:"utf8",timeout:10000});
  assert.equal(z.status,0,z.stderr);
  assert.deepEqual(z.stdout.trim().split(/\r?\n/),r.proof.expected);
  const { publishMachine } = (await compile(gamma,file("publish"))).bindings;
  const { indexerMachine } = (await compile(gamma,file("indexer"))).bindings;
  const direct = decision(r);
  assert.equal(direct.later,false);
  assert.equal(direct.fields.length,6);
  assert.ok(direct.fields.every(f => f.status === "determined"));
  assert.equal(direct.recordChecks.length,4);
  assert.ok(direct.recordChecks.every(f => f.status === "equal"));
  confirm(publishMachine,indexerMachine,direct.example);
  assert.equal(direct.example.write.attemptId,2);
  assert.equal(direct.example.request.attemptId,1);
  assert.equal(r.rows.length,6);
  for (const row of r.rows.filter(x => x.later)) {
    assert.ok(row.recordChecks.every(c => c.status === "differs"));
    assert.ok(row.fields.every(f => f.status === "varies"));
    assert.equal(row.pairs.length,2);
    const pair = row.pairs.find(p=>p.from==="secondCaller");
    assert.deepEqual(pair.changed,["edit.base","edit.blob","edit.channel","edit.operation"]);
    assert.deepEqual(pair.before.caller,pair.after.caller);
    assert.deepEqual(pair.before.request,pair.after.request);
    assert.deepEqual(pair.before.answer,pair.after.answer);
    assert.deepEqual(pair.before.inputs.slice(1),pair.after.inputs.slice(1));
    assert.equal(pair.before.write.atMs,row.event==="Repository.find::Absent" ? 5000 : 0);
    for (const side of [pair.before,pair.after,...row.recordTraces]) {
      assert.ok(side.inputs.length + side.caller.trace.length + side.continuation.second.trace.length + 1 <=
        r.bounds.writerBatchSteps);
      confirmBatch(publishMachine,indexerMachine,side);
    }
    const { before,after,changed } = row.pairs[0];
    assert.deepEqual(changed,["accept","observed"]);
    assert.deepEqual(before.caller,after.caller);
    assert.deepEqual(before.request,after.request);
    assert.deepEqual(before.answer,after.answer);
    assert.equal(before.answer.kind,row.event);
    assert.deepEqual(before.inputs.slice(0,-1),after.inputs.slice(0,-1));
    assert.equal(before.inputs.at(-1).event.kind,"Repository.current::Head");
    assert.notEqual(before.inputs.at(-1).event.payload,after.inputs.at(-1).event.payload);
    assert.ok(before.anchor < before.inputs.length-1);
    for (const side of [before,after]) {
      if (row.event === "Repository.find::Known") {
        assert.equal(side.write.attemptId,5);
        assert.equal(side.request.attemptId,3);
        confirmBatch(publishMachine,indexerMachine,side);
      } else confirm(publishMachine,indexerMachine,side);
    }
  }
  const text = exchangeMessages(r).join("\n");
  assert.match(text,/this decision only/);
  assert.match(text,/changed a later Repository.current::Head/);
  assert.match(text,/resumed the first caller/);
  assert.match(text,/second ticket with identical Writer answers/);
  assert.match(text,/simulated host/);
  for (const k of ["paths","decisions","replays"]) assert.ok(r.explored[k] <= r.bounds[k]);
});

test("no caller, a blocked start or a rejected write cannot earn a Writer guarantee",async t => {
  const { save } = fixture(t);
  const indexer = save("indexer",read("indexer"));
  const missing = await check(indexer);
  assert.equal(missing.status,"unverified");
  assert.match(missing.error,/No matching local peer/);
  const caller = save("blocked",read("publish").replace("requested == blob","requested != requested"));
  const rejected = await check(indexer,{peerFile:caller});
  assert.equal(rejected.status,"no-replay",rejected.error);
  assert.ok(rejected.explored.guarded > 0);
  const task = save("publish",read("publish"));
  const wrong = src => src.replace("apply(s.head, revision",
    "apply(Change { operation: s.head.blob, channel: s.head.channel, base: s.head.base, blob: s.head.blob }, revision");
  const stopped = await check(save("guarded",wrong(read("indexer"))),{peerFile:task});
  assert.equal(stopped.status,"no-replay",stopped.error);
  assert.ok(stopped.explored.guarded > 0);
  for (const r of [rejected,stopped]) for (const row of r.rows) {
    assert.ok(row.fields.every(f => f.status === "open"));
    assert.ok(row.recordChecks.every(c => c.status === "open"));
  }
  // The unguarded version is still deterministic. One field now carries
  // a different value than the triggering request, witnessed in SQLite.
  const changed = await check(save("changed",wrong(stripped("04-bench/exp5-publish/indexer.gamma"))),{peerFile:task});
  assert.equal(changed.status,"analyzed",changed.error);
  const row = decision(changed);
  assert.ok(row.fields.every(f=>f.status==="determined"));
  assert.deepEqual(row.recordChecks.filter(c=>c.status==="differs").map(c=>c.writePath),["edit.operation"]);
  const { indexerMachine } = (await compile(gamma,changed.program.file)).bindings;
  const { publishMachine } = (await compile(gamma,task)).bindings;
  confirm(publishMachine,indexerMachine,row.recordTraces[0]);
});

test("interface labels, guards and sibling discovery are all optional for a matching task", async t => {
  const {save} = fixture(t);
  const rename = name => stripped("04-bench/exp5-publish/" + name + ".gamma")
    .replaceAll("Catalog","Mailbox").replaceAll("publish","reserve").replaceAll("Repository","Remote")
    .replaceAll("Indexer","Processor").replaceAll("Publish","Booking").replaceAll("current","probe")
    .replaceAll("Head","Version").replaceAll("apply","write").replaceAll("observed","version_seen");
  save("protocol",rename("protocol"));
  const peerFile = save("starter",rename("publish"));
  const r = await check(save("worker",rename("indexer")),{ peerFile });
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.program.local.selection,"explicit");
  assert.equal(r.program.local.operation,"Mailbox.reserve");
  assert.equal(decision(r).event,"Remote.probe::Version");
  assert.equal(decision(r).operation,"Remote.write");
  assert.ok(decision(r).fields.every(f => f.status === "determined"));
  assert.ok(r.rows.some(x => x.pairs?.some(pair => pair.changed.includes("version_seen"))));
  const later = r.rows.find(x=>x.event==="Remote.find::Known");
  assert.ok(later.fields.every(f=>f.status==="varies"));
  assert.equal(later.pairs[0].before.continuation.resumed.event.kind,"Mailbox.reserve::Decided");
  assert.equal(later.pairs[1].from,"secondCaller");
});

test("a changed adapter claim or persisted queue invalidates the prefix", async t => {
  const store = SqliteGammaStore.prototype;
  const claim = store.claimPendingOutbox;
  let injected = 0;
  t.mock.method(store,"claimPendingOutbox",function(...args) {
    const rows = claim.apply(this,args);
    for (const row of rows) if (!row.readonly) { row.payload.observed = "different"; injected++; }
    return rows;
  });
  const changed = await check(file("indexer"));
  assert.ok(injected);
  assert.equal(changed.status,"unverified");
  assert.match(changed.error,/claim/);
  t.mock.restoreAll();
  const bind = store.linkWriter;
  t.mock.method(store,"linkWriter",function(...args) {
    const q = bind.apply(this,args);
    return { flush:() => {
      const id = q.flush();
      this.db.prepare("UPDATE local_calls SET subject_json=json_set(subject_json,'$.blob','other') WHERE batch=?").run(id);
      return id;
    } };
  });
  const drift = await check(file("indexer"));
  assert.equal(drift.status,"unverified");
  assert.match(drift.error,/disagree|changed/);
});

test("a stale queue head or changed local receipt cannot establish a second-item write",async t => {
  const {save} = fixture(t);
  const peerFile = save("peer",read("publish"));
  const initial = read("indexer");
  const stale = initial.replace("Repository.current(next,","Repository.current(s.head,");
  const fabricated = initial.replace("reply Catalog.publish(s.head, receipt)",
    'reply Catalog.publish(s.head, Receipt { change: receipt.change, previous: receipt.previous, accepted: receipt.accepted, revision: "other" })');
  for (const [name,code] of [["stale",stale],["fabricated",fabricated]]) {
    assert.notEqual(code,initial);
    const r = await check(save(name,code),{peerFile});
    assert.equal(r.status,"analyzed",r.error);
    const fixed = decision(r).fields.filter(f=>f.status==="determined");
    if (name === "stale") assert.deepEqual(fixed.map(f=>f.name),["observed"]);
    else assert.equal(fixed.length,6);
    const known = r.rows.find(x=>x.event==="Repository.find::Known");
    assert.ok(!known.example && !known.pairs && known.fields.every(f=>f.status==="open"));
    if (name==="stale") assert.ok(r.explored.guarded);
    else assert.ok(r.gaps.some(g=>g.includes("echo")));
  }
  const wrong = stripped("04-bench/exp5-publish/indexer.gamma")
    .replace("Repository.current(next,","Repository.current(s.head,");
  const rejected = await check(save("unchecked",wrong),{peerFile});
  assert.equal(rejected.status,"analyzed",rejected.error);
  const row = decision(rejected);
  assert.ok(row.recordChecks.every(c=>c.status==="differs"));
  const {before,after} = row.pairs.find(p=>p.from==="secondCaller");
  assert.deepEqual(before.request,after.request);
  assert.deepEqual(before.answer,after.answer);
  assert.equal(before.request.payload.edit.operation,before.caller.waiting.caller);
  assert.equal(before.write.payload.edit.operation,before.continuation.second.waiting.caller);
  assert.notEqual(before.write.payload.edit.operation,after.write.payload.edit.operation);
});

test("the real verifier, persisted first answer and second claim all have to agree",async t => {
  const store = SqliteGammaStore.prototype;
  const claim = store.claimPendingOutbox, link = store.linkWriter;
  let rejected = 0;
  t.mock.method(store,"linkWriter",function(task,writer,verify) {
    return link.call(this,task,writer,(subject,answer) => {
      verify(subject,answer);
      rejected++;
      return false;
    });
  });
  const denied = await check(file("indexer"));
  assert.ok(rejected);
  assert.equal(denied.status,"unverified");
  assert.match(denied.error,/Unconfirmed local evidence/);
  t.mock.restoreAll();
  for (const mutation of ["answer","claim"]) {
    let injected = 0;
    t.mock.method(store,"claimPendingOutbox",function(...args) {
      const rows = claim.apply(this,args);
      const changed = this.db.prepare("SELECT 1 FROM local_calls WHERE answer_json IS NOT NULL").get();
      for (const row of rows) if (changed && !row.readonly) {
        if (mutation === "answer") this.db.prepare("UPDATE local_calls SET answer_json='{}' WHERE seq=1").run();
        else row.payload.edit.operation = "wrong ticket";
        injected++;
      }
      return rows;
    });
    const r = await check(file("indexer"));
    assert.ok(injected);
    assert.equal(r.status,"unverified");
    assert.match(r.error,mutation==="answer" ? /caller answers/ : /claim/);
    t.mock.restoreAll();
  }
});

test("a non-Writer direct scope cannot reuse a genuine later target from an input schedule",async t => {
  const {save} = fixture(t);
  const path = save("repeat",quote.replace("price * 2","(price + tax) * 2")
    .replace("on Desk.buy::{Paid | TimedOut | UncertainCrash} => enter Done",
      'on Desk.buy::Paid => { send Desk.buy(1, "new", timeout: 1s) enter Paying } on Desk.buy::{TimedOut | UncertainCrash} => enter Done'));
  const before = {init:{price:2,tax:3}};
  const samples = [{operation:"Desk.buy",writeAttemptId:3,before,after:before,events:[
    {atMs:0,event:{kind:"Desk.quote::Approved",attemptId:1,claimGen:1,payload:"ok"}},
    {atMs:0,event:{kind:"Desk.buy::Paid",attemptId:2,claimGen:1}},
  ]}];
  const r = await check(path,{samples});
  assert.equal(r.status,"analyzed",r.error);
  const broad = r.rows.find(x=>x.later && x.request==="Desk.quote");
  const direct = r.rows.find(x=>!x.later && x.request==="Desk.quote");
  const { before:a, after:b } = broad.pairs[0];
  assert.deepEqual([a.write.attemptId,b.write.attemptId],[2,3]);
  assert.equal(b.write.payload.permit,"new");
  assert.ok(broad.fields.every(f=>f.status === "varies"));
  assert.equal(direct.example.write.attemptId,2);
  assert.equal(direct.example.write.payload.permit,direct.example.answer.payload);
  assert.ok(direct.fields.every(f=>f.status==="determined"));
});

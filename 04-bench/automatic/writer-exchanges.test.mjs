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
    assert.ok(row.recordChecks.every(c => c.status === "open"));
    if (row.event === "Repository.find::Known") {
      assert.ok(!row.example && !row.pairs && row.fields.every(f => f.status === "open"));
      continue;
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
    for (const side of [before,after]) confirm(publishMachine,indexerMachine,side);
  }
  const text = exchangeMessages(r).join("\n");
  assert.match(text,/this decision only/);
  assert.match(text,/changed a later Repository.current::Head/);
  assert.ok(r.explored.replays <= r.bounds.replays);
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

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerTable } from "../../compiler/bin/model/caller-actions.mjs";
import { callerActions } from "../../compiler/bin/model/caller-action-run.mjs";
import { callerActionLines } from "../../compiler/bin/model/caller-action-text.mjs";
import { checkDecisions } from "../../compiler/bin/model/decision-coverage.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=path=>readFileSync(join(import.meta.dirname,"..",path),"utf8");
const runtime=new URL("../../runtime/src/index.ts",import.meta.url).href;
const cleanup=read("litter/cleanup.gamma");
const summary=r=>callerActionLines(r,r.digest,true);
const details=r=>callerActionLines(r,r.digest).join("\n");
const lookup=(r,s,e)=>r.claim.rows.find(x=>x.state===s && x.event===e);
function build(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-callers-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file);
  return {dir,file,plan,run:(projection=plan)=>callerActions(gamma,file,plan.digest,projection),
    async bindings() {
      const out=join(dir,"main.ts");
      execFileSync(gamma,["build",file,out,"--runtime-import",runtime]);
      return import(pathToFileURL(out));
    }};
}

test("every active state and caller, with an independently written cancellation schedule",async t=>{
  const {run,bindings,dir}=build(t,cleanup), r=await run();
  assert.equal(r.status,"proved",r.error);
  assert.deepEqual(r.claim.callers,["Choose","Cancel"]);
  assert.deepEqual(r.claim.live,["Counting","Choosing","Texting"]);
  assert.deepEqual(r.claim.rows.map(a=>a.kind),["ignore","stop","queue","stop","ignore","ignore"]);
  assert.equal(new Set(r.samples.map(s=>s.cell)).size,6);
  assert.ok(r.claim.noPriorWrites.includes("Choosing") && !r.claim.noPriorWrites.includes("Texting"));
  assert.ok(!r.claim.noFutureWrites.includes("Choosing") && r.claim.noFutureWrites.includes("Texting"));
  assert.match(details(r),/Counting ignores Choose[.]\n  Texting ignores Choose, Cancel/);
  assert.match(details(r),/v1.message = "Cancelled"\n    v1.teams = 0/);
  assert.match(details(r),/No other writes in this instance/);
  assert.match(summary(r)[0],/Choose · Counting ignores it, Choosing queues Phone.text/);
  assert.match(summary(r)[0],/Cancel stops both before writes \("Cancelled"\)[.] Texting ignores both/);

  const {cleanupMachine,cleanupViews}=await bindings(), id="plan";
  for (const when of ["pending","in flight","after count","after choice"]) {
    const dbPath=join(dir,when), messages=[], desk=Promise.withResolvers(), phone=Promise.withResolvers();
    let enquiries=0;
    function open(bootId) {
      const store=new SqliteGammaStore({dbPath,bootId,nowMs:()=>11});
      return createRunner(cleanupMachine,store,{execEmit:assert.fail,execSend(call) {
        if (call.kind==="Desk.count") { enquiries++;return desk.promise; }
        assert.equal(call.kind,"Phone.text");
        messages.push(call.payload);
        return phone.promise;
      }});
    }
    const worker=open("one"), late=when==="after choice";
    const choose=n=>worker.dispatch(id,{kind:"Choose",eventId:"e"+n,payload:{narrow:n===2}});
    const cancel=()=>worker.dispatch(id,{kind:"Cancel",eventId:"cancel"});
    worker.create(id,{site:"Lake",date:"Sat",captain:"Jo"});
    choose(1);
    const first=when==="pending" ? undefined : worker.pump(id);
    assert.equal(enquiries,when==="pending"?0:1);
    if (when==="pending" || when==="in flight") cancel();
    desk.resolve({tag:"SignedUp",value:9});
    await first;
    if (when==="after count") cancel();
    if (late) {
      assert.equal(choose(1).duplicate,true);
      assert.equal(choose(2).state.tag,"Texting");
      assert.equal(cancel().state.tag,"Texting");
      const next=worker.pump(id);
      assert.equal(choose(3).state.value,5);
      assert.equal(worker.dispatch(id,{kind:"Cancel",eventId:"another"}).state.tag,"Texting");
      phone.resolve({tag:"Accepted"});
      await next;
    }
    worker.store.close();
    const second=open("two");
    try {
      await second.pumpUntilQuiescent(id);
      const state=second.dispatch(id,{kind:"Choose",eventId:"again",payload:{narrow:false}}).state;
      assert.deepEqual(cleanupViews.v1(state),late?{message:"Text sent",teams:5}:{message:"Cancelled",teams:0});
      assert.deepEqual(messages,late?[{to:"Jo",site:"Lake",date:"Sat",teams:5}]:[]);
      const rows=second.store.db.prepare("SELECT kind FROM outbox WHERE readonly=0").all();
      assert.equal(rows.length,Number(late));
    } finally { second.store.close(); }
  }
});

test("the print desk can withdraw with two quotes dispatched and an alarm about to fire",async t=>{
  const {run,bindings}=build(t,read("auto-holdout/dispatch/dispatch.gamma")), r=await run();
  assert.equal(r.status,"proved",r.error);
  assert.equal(lookup(r,"Collecting","Withdraw").kind,"stop");
  assert.equal(lookup(r,"Booking","Withdraw").kind,"ignore");
  assert.equal(lookup(r,"Collecting","SetBudget").kind,"handler");
  assert.ok(r.claim.noPriorWrites.includes("Collecting") && !r.claim.noPriorWrites.includes("Booking"));
  assert.deepEqual(summary(r),[]);
  const {dispatchMachine}=await bindings(), id="order", held=Promise.withResolvers();
  let now=0;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now}), calls=[];
  const worker=createRunner(dispatchMachine,store,{execEmit:assert.fail,execSend(c){calls.push(c.kind);return held.promise;}});
  worker.create(id,{order:"Flyers",run:{artwork:"logo",copies:100},due:30000,budget:11});
  const active=worker.pump(id);
  assert.deepEqual(calls,["Press.quote.pier","Press.quote.hill"]);
  now=9999;
  const state=worker.dispatch(id,{kind:"Withdraw",eventId:"w"}).state;
  now=10000;
  held.resolve({tag:"Offered",value:{press:"Pier",run:{artwork:"logo",copies:100},
    ticket:"X",cents:1,ready:25000,expires:28000}});
  await active;
  try {
    await worker.pumpUntilQuiescent(id);
    assert.equal(state.tag,"Withdrawn");
    assert.deepEqual(worker.getState(id).state,state);
    assert.equal(calls.length,2);
    assert.deepEqual(store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(r=>r.status),
      ["Cancelled","Cancelled"]);
    assert.equal(store.db.prepare("SELECT status FROM timers").get().status,"Cancelled");
  } finally { store.close(); }
});

test("two readings can share a state and an alarm can start the next call in its own round",async t=>{
  const titles=await build(t,read("auto-holdout/field/subtitle/app.gamma")).run();
  const sample=titles.samples.find(s=>s.result.tag==="Queued");
  assert.equal(lookup(titles,"Queued","Withdraw").kind,"ignore");
  assert.deepEqual(sample.inputs.slice(1).map(i=>i.event.kind).sort(),
    ["Catalog.locate.english::Found","Catalog.locate.french::Found","Withdraw"]);
  assert.deepEqual(sample.writes,["Feed.attach"]);
  const telescope=await build(t,read("automatic/observatory.gamma")).run();
  const last=telescope.samples.find(s=>s.result.tag==="Inspecting");
  assert.equal(lookup(telescope,"Inspecting","Begin").kind,"ignore");
  assert.deepEqual(last.inputs.slice(-2).map(i=>[i.atMs,i.event.kind]),[[5000,"Wake"],[5000,"Begin"]]);
  assert.deepEqual(last.attempts.at(-1),{attemptId:3,status:"Dispatched"});
});

test("a recipient writing during a declared read breaks the environmental assumption",async t=>{
  const {run,bindings}=build(t,cleanup), r=await run(), {cleanupMachine}=await bindings();
  assert.ok(r.claim.noPriorWrites.includes("Choosing"));
  for (const change of [false,true]) {
    const recipient=new DatabaseSync(":memory:"), store=new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>0});
    recipient.exec("CREATE TABLE messages(site TEXT)");
    try {
      const worker=createRunner(cleanupMachine,store,{execEmit:assert.fail,async execSend(c) {
        assert.equal(c.kind,"Desk.count");
        assert.equal(c.readonly,true);
        if (change) recipient.prepare("INSERT INTO messages VALUES (?)").run(c.payload.site);
        return {tag:"SignedUp",value:9};
      }});
      worker.create("plan",{site:"Lake",date:"Sat",captain:"Jo"});
      await worker.pump("plan");
      assert.equal(worker.dispatch("plan",{kind:"Cancel"}).state.tag,"Cancelled");
      assert.equal(store.db.prepare("SELECT count(*) AS n FROM outbox WHERE readonly=0").get().n,0);
      assert.equal(recipient.prepare("SELECT count(*) AS n FROM messages").get().n,Number(change));
    } finally {store.close();recipient.close();}
  }
});

const reserve="{ send Stock.hold(id, timeout: 1s) enter Holding }";
function shelf(bits) {
  return `module Shelf
version 1
event { Pick Drop }
external Stock {
  send readonly count(id: String, timeout: Duration) -> There | TimedOut
  send hold(id: String, timeout: Duration) -> Held | TimedOut | UncertainCrash
}
states v1 { Looking Ready Holding terminal Done terminal Closed }
machine Shelf(id: String, allow: Bool) uses Stock {
  init() => { send Stock.count(id, timeout: 2s) enter Looking }
  state Looking after 1s => Bell {
    ignore Pick
    on Drop => enter Closed
    on Bell => ${bits&1 ? reserve : "enter Ready"}
    on Stock.count::There => ${bits&2 ? reserve : "enter Ready"}
    on Stock.count::TimedOut => enter Ready
  }
  state Ready {
    on Drop => ${bits&4 ? "if allow "+reserve+" else { enter Closed }" : "enter Closed"}
    on Pick => ${reserve}
  }
  state Holding {
    ignore Pick, Drop
    on Stock.hold::Held => enter Done
    on Stock.hold::TimedOut => enter ${bits&8 ? "Ready" : "Done"}
    on Stock.hold::UncertainCrash => enter ${bits&16 ? "Looking" : "Done"}
  }
}
view v1 -> String {
  Looking => "Counting"
  Ready => "Available"
  Holding => "Waiting"
  Done => "Held"
  Closed => "Closed"
}`;
}

test("all 32 combinations of timer, reply and conditional writes and two possible return edges",async t=>{
  for (let bits=0;bits<32;bits++) {
    const {run}=build(t,shelf(bits)), r=await run();
    assert.equal(r.status,"proved",r.error);
    const {noPriorWrites:prior,noFutureWrites:later}=r.claim;
    // The only paths back from Holding are the timeout to Ready and
    // uncertain recovery to Looking. Looking can still reach Ready by
    // count timeout, including when both earlier alternatives reserve.
    assert.equal(prior.includes("Looking"),!(bits&16));
    assert.equal(prior.includes("Ready"),!(bits&24));
    assert.equal(prior.includes("Holding"),false);
    assert.equal(later.includes("Holding"),!(bits&24));
    assert.equal(later.includes("Ready"),false);
    assert.equal(lookup(r,"Ready","Drop").kind,bits&4?"handler":"stop");
    assert.equal(lookup(r,"Ready","Pick").kind,"queue");
    assert.equal(summary(r).length,bits&28?0:1);
  }
});

test("a different write at launch propagates through the earlier reply",async t=>{
  const source=shelf(0).replace("send readonly count","send count")
    .replace("There | TimedOut","There | TimedOut | UncertainCrash")
    .replace("Stock.count::TimedOut","Stock.count::{TimedOut | UncertainCrash}");
  const r=await build(t,source).run();
  assert.equal(r.status,"proved",r.error);
  assert.equal(lookup(r,"Looking","Drop").kind,"stop");
  assert.equal(lookup(r,"Ready","Drop").kind,"stop");
  assert.ok(!r.claim.noPriorWrites.includes("Looking") && !r.claim.noPriorWrites.includes("Ready"));
  assert.deepEqual(summary(r),[]);
  assert.match(details(r),/Earlier writes are not ruled out/);
  assert.doesNotMatch(details(r),/No writes before/);
});

test("a preceding write, a later retry, a handled stay and a deferred replay are distinct",async t=>{
  const late=cleanup.replace("ignore Cancel","on Cancel => enter Cancelled");
  const retry=cleanup.replace("enter Unsure(teams) }\n  }",
    "send Phone.text(captain, site, date, teams, timeout: 5s) enter Texting(teams) }\n  }");
  const stay=cleanup.replace("ignore Choose\n    ignore Cancel","on Choose(other) => stay Texting(teams)\n    ignore Cancel");
  for (const source of [late,retry,stay]) {
    assert.notEqual(source,cleanup);
    const r=await build(t,source).run();
    assert.equal(r.status,"proved",r.error);
    assert.deepEqual(summary(r),[]);
    if (source===late) {
      assert.equal(lookup(r,"Texting","Cancel").kind,"stop");
      assert.match(details(r),/Cancel in Texting.*Earlier writes are not ruled out/);
      assert.equal(r.claim.noPriorWrites.includes("Texting"),false);
    } else if (source===retry) {
      assert.equal(r.claim.noFutureWrites.includes("Texting"),false);
      assert.doesNotMatch(details(r),/No other writes/);
    } else {
      assert.equal(lookup(r,"Texting","Choose").kind,"handler");
      assert.doesNotMatch(details(r),/Texting ignores Choose/);
    }
  }
  for (const source of [cleanup.replace("ignore Choose","defer Choose"),
      cleanup.replace("external Desk {","external Desk { emit note()")
        .replace("enter Cancelled","emit Desk.note() enter Cancelled")]) {
    const r=await build(t,source).run();
    assert.equal(r.status,"unverified",r.error);
    assert.match(r.error,/emission or deferred replay/);
    assert.deepEqual(summary(r),[]);
  }
});

test("no missing branch, stale display, unknown event or unconfirmed table reaches the short review",async t=>{
  const {run,file,plan}=build(t,cleanup);
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file]));
  raw.handlers.find(h=>h.event==="Choose").routes[0].sends=[];
  assert.throws(()=>checkDecisions(raw),/coverage mismatch/);
  const p=await program(gamma,file);
  p.machine.inputs.events.delete("Choose");
  assert.throws(()=>callerTable(plan,p),/Incomplete state or caller list/);
  const stale=await run({...plan,viewConstants:[]});
  assert.equal(stale.status,"unverified");
  assert.deepEqual(summary(stale),[]);
  const original=await run();
  assert.deepEqual(callerActionLines(original,"other",true),[]);
  for (const edit of [
    r=>r.claim.rows.pop(),r=>r.samples.pop(),r=>r.claim.displays[0].value="Other",
    r=>r.claim.noPriorWrites.splice(0),r=>r.samples[0].writes.push("Phone.text")
  ]) {
    const r=structuredClone(original);
    edit(r);
    assert.deepEqual(summary(r),[]);
  }
  for (const label of ["Cannot  stop","x".repeat(140)]) {
    const r=await build(t,cleanup.replace('"Cancelled"',JSON.stringify(label))).run();
    assert.equal(r.status,"proved",r.error);
    assert.deepEqual(summary(r),[]);
    assert.ok(details(r).includes(JSON.stringify(label)));
  }
});

test("restoring a cancelled request in SQLite fails the CLI and suppresses the proof",t=>{
  const {dir,file}=build(t,cleanup),out=join(dir,"review"),fault=join(dir,"restore.mjs");
  writeFileSync(fault,`import { SqliteGammaStore } from ${JSON.stringify(runtime)};
    const persist=SqliteGammaStore.prototype.persistTransitionInTx;
    SqliteGammaStore.prototype.persistTransitionInTx=function(...args) {
      persist.apply(this,args);
      const row=this.db.prepare("SELECT 1 FROM consumed_events WHERE event_id='action-1'").get();
      if (row) this.db.exec("UPDATE outbox SET status='Pending' WHERE status='Cancelled'");
    };`);
  const result=spawnSync(gamma,["review",file,"--out",out,"--brief"],
    {encoding:"utf8",env:{...process.env,NODE_OPTIONS:"--import="+pathToFileURL(fault).href},timeout:90000});
  assert.ifError(result.error);
  assert.equal(result.status,1,result.stdout);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"failed");
  assert.equal(report.evidence.callerActions.status,"disagreement");
  assert.match(result.stdout,/Different SQLite status for request/);
  assert.doesNotMatch(result.stdout,/Texting ignores both/);
});

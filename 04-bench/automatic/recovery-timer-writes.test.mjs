// A permit can unlock several writes at one timer. A returned adapter
// answer is not necessarily a committed Gamma event.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { load } from "../../compiler/bin/model/recovery.mjs";
import { bounds, crash } from "../../compiler/bin/model/recovery-search.mjs";
import { extraCrashes } from "../../compiler/bin/model/reply-crashes.mjs";
import { fixture, gamma } from "./recovery-fixture.mjs";
import { invoke } from "./bare.mjs";

const shipping = `module Shipping
version 1
type Permit { code: String, until: Instant }

external Desk {
  send readonly permit(order: String, timeout: Duration) -> Approved(Permit) | TimedOut
}
external Accounts {
  send charge(order: String, code: String, timeout: Duration, safe_until: Instant)
    -> Paid | Expired | TimedOut | UncertainCrash
}
external Carrier {
  send release(order: String, code: String, timeout: Duration, safe_until: Instant)
    -> Sent | Expired | TimedOut | UncertainCrash
}

states v1 {
  Waiting(Option<Permit>)
  Sending
  terminal Shipped
  terminal Cancelled
  terminal CheckCarrier
}
machine Shipping(order: String) uses Desk, Accounts, Carrier {
  init() => {
    send Desk.permit(order, timeout: 2s)
    enter Waiting(None)
  }
  state Waiting(pair) after 1s => Close {
    on Desk.permit::Approved(x) => stay Waiting(Some(x))
    on Desk.permit::TimedOut => stay Waiting(None)
    on Close => {
      match pair {
        None => enter Cancelled
        Some(p) => {
          if order != "" && p.code != "" && p.code != order && now < p.until {
            send Accounts.charge(order, p.code, timeout: 3s, safe_until: p.until)
            send Carrier.release(order, p.code, timeout: 4s, safe_until: p.until)
            enter Sending
          } else { enter Cancelled }
        }
      }
    }
  }
  state Sending {
    on Accounts.charge::Paid => stay Sending
    on Accounts.charge::{Expired | TimedOut} => enter Cancelled
    on Accounts.charge::UncertainCrash => enter Cancelled
    on Carrier.release::Sent => enter Shipped
    on Carrier.release::{Expired | TimedOut | UncertainCrash} => enter CheckCarrier
  }
}

`;

const timerModule = "compiler/bin/model/recovery-timers.mjs";
const routes = ["Accounts.charge","Carrier.release"];

test("recovery can cancel a shipment after the simulated carrier accepted it", t=>{
  const f = fixture(t,shipping);
  const result = invoke(f.dir,gamma,["review","app.gamma","--recover","--out","review"]);
  assert.equal(result.status,0,result.stdout);
  assert.match(result.stdout,/recipient recorded Carrier.release #3 before the crash.*Cancelled without handling its reply/);
  assert.match(result.stdout,/Recovery handled Accounts.charge::UncertainCrash for #2/);
  const {evidence:e} = JSON.parse(readFileSync(join(f.dir,"review/report.json")));
  const r = e.recovery;
  assert.equal(r.status,"sampled");
  assert.equal(e.currentAnswers.recovery.status,"sampled");
  assert.deepEqual([r.discovery.sites,r.crashes,r.redeliveries],[4,9,10]);
  assert.ok(r.crashes<=bounds.crashes);
  const [batch] = r.discovery.replyPaths.timedBatches;
  assert.deepEqual([batch.timer,batch.atMs,batch.committedCase],["Close",1000,8]);
  assert.deepEqual(batch.writes.map(w=>[w.operation,w.beforeCase,w.afterCase]),
    [[routes[0],4,5],[routes[1],6,7]]);
  const cuts = r.cases.slice(4,8), last = cuts.at(-1);
  const {order} = last.args, {code,until} = last.prefix[2].answer;
  assert.ok(order && code && order!==code && until>1000);
  const payload = {order,code};
  const issued = routes.map((kind,i)=>({kind,attemptId:2+i,readonly:false,
    timeoutMs:3000+i*1000,safeUntilMs:until,payload}));
  const writes = routes.map(kind=>({kind,payload,ordinary:1,idempotent:1}));
  for (const [i,c] of cuts.entries()) {
    const cmd = issued[Math.floor(i/2)], count = [0,1,1,2][i];
    assert.deepEqual([c.cut,c.kind,c.fromReply],[i%2 ? "after-write" : "before-write",cmd.kind,batch.id]);
    assert.deepEqual(c.interrupted,{...cmd,instanceId:"sample",claimGen:1});
    assert.equal(c.machineDigest,last.machineDigest);
    assert.deepEqual(c.prefix.map(t=>t.event??t.send),
      ["Init","Desk.permit","Desk.permit::Approved","Close",...routes.slice(0,count)]);
    assert.deepEqual(c.prefix[3].issued,issued);
    assert.deepEqual(c.saved.work,issued.map(x=>({...x,status:"Dispatched",claimGen:1})));
    assert.deepEqual(c.saved.settled.map(s=>s.attemptId),[1]);
    assert.deepEqual(c.saved.writes,writes.slice(0,count));
    const [o] = c.recovery.outcomes;
    assert.deepEqual(o.trace.map(s=>s.event),["Accounts.charge::UncertainCrash"]);
    assert.deepEqual(o.settled.map(s=>s.attemptId),[1,2]);
    assert.equal(o.state.tag,"Cancelled");
    assert.deepEqual(o.writes,c.saved.writes);
    assert.deepEqual(c.recovery.checks.map(x=>x.event.attemptId),[cmd.attemptId]);
  }
  assert.equal(last.prefix[4].reply.tag,"Paid");
  assert.equal(last.recovery.outcomes[0].interruptedRow.status,"Cancelled");
  assert.deepEqual(r.retiredWrites,[{caseIndex:7,beforeCase:6,outcomeIndex:0,operation:routes[1],
    instanceId:"sample",attemptId:3,claimGen:1,payload,ordinary:1,
    other:{event:"Accounts.charge::UncertainCrash",attemptId:2,claimGen:1}}]);
  assert.ok(r.gaps.includes("No recorded transition for Carrier.release::UncertainCrash"));
  const delivered = r.cases[batch.committedCase];
  assert.equal(delivered.saved.state.tag,"Shipped");
  assert.deepEqual(delivered.saved.writes,writes);
  assert.deepEqual(delivered.recovery.checks.map(x=>x.event.kind),
    ["Close","Accounts.charge::Paid","Carrier.release::Sent"]);

  // Disable only the extra schedule. The ordinary search could miss both
  // requests, and every one of its earlier cases must still be present.
  f.mutate(timerModule,"if (offers && issued?.length>1)","if (false)");
  const old = f.run();
  assert.deepEqual(old.cases,r.cases.slice(0,4));
  assert.deepEqual(old.retiredWrites,[]);
  for (const op of routes) assert.ok(old.gaps.includes("No interrupted send for "+op));
});

test("keeping the sibling live changes which uncertainty the application handles", t=>{
  const source = shipping.replace("Accounts.charge::UncertainCrash => enter Cancelled",
    "Accounts.charge::UncertainCrash => stay Sending");
  const r = fixture(t,source).run();
  const [batch] = r.discovery.replyPaths.timedBatches;
  const last = r.cases[batch.writes[1].afterCase], [o] = last.recovery.outcomes;
  assert.deepEqual(last.saved.writes.map(x=>x.kind),routes);
  assert.deepEqual(o.trace.map(s=>s.event),routes.map(name=>name+"::UncertainCrash"));
  assert.equal(o.state.tag,"CheckCarrier");
  assert.equal(o.interruptedRow.status,"Settled");
  assert.deepEqual(r.retiredWrites,[]);
});

test("SQLite claims both writes before committing either answer, even on a tight budget",async t=>{
  const f = fixture(t,shipping);
  const file = join(f.dir,"app.gamma"), p = await load(gamma,file);
  async function extra(slots) {
    const cases = [{kind:"Desk.permit",cut:"read-in-flight"}], gaps = new Set();
    const audit = await extraCrashes(gamma,file,p,cases,{...bounds,crashes:1+slots},gaps);
    assert.ok(gaps.has("Additional crash points beyond the limit"));
    assert.ok(cases.length<=1+slots);
    assert.equal(audit.added.length,cases.length-1);
    return cases.slice(1);
  }
  assert.deepEqual(await extra(3),[]);
  const cuts = await extra(4);
  assert.equal(cuts.length,4);
  const kill = (target,dir=mkdtempSync(join(f.dir,"kill-")))=>crash(gamma,file,p,dir,target);
  for (const i of [2,3]) {
    // Open the dead worker and recipient independently, before recovery.
    const dir = mkdtempSync(join(f.dir,"worker-")), target = cuts[i];
    kill(target,dir);
    const db = new DatabaseSync(join(dir,"gamma.sqlite"),{readOnly:true});
    const peer = new DatabaseSync(join(dir,"peer.sqlite"),{readOnly:true});
    try {
      const until = target.path[0].prefix.reads[0].reply.value.until;
      assert.deepEqual(db.prepare(`SELECT kind,attempt_id,status,claim_gen,timeout_ms,safe_until_ms
        FROM outbox ORDER BY attempt_id`).all().map(Object.values),[
        ["Desk.permit",1,"Settled",1,2000,null],
        ["Accounts.charge",2,"Dispatched",1,3000,until],
        ["Carrier.release",3,"Dispatched",1,4000,until]]);
      assert.deepEqual(Object.values(db.prepare("SELECT name,status,due_at_ms FROM timers").get()),
        ["Close","Fired",1000]);
      assert.deepEqual(peer.prepare("SELECT request FROM log ORDER BY rowid").all().map(x=>JSON.parse(x.request)),
        routes.slice(0,i-1).map(kind=>[kind,target.claim.payload]));
    } finally { peer.close(); db.close(); }
    // Drive the ordinary runtime directly from each dead image, without
    // the sampler's recovery session or any simulated adapter response.
    const store = new SqliteGammaStore({dbPath:join(dir,"gamma.sqlite"),bootId:"cold",nowMs:()=>1000});
    try {
      const runner = createRunner(p.machine,store,{async execSend() { assert.fail("unexpected reissue"); }});
      const stats = await runner.pump("sample");
      assert.equal(stats.abandonedRecovered,1);
      assert.equal(runner.getState("sample").state.tag,"Cancelled");
      assert.deepEqual(store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(r=>r.status),
        ["Settled","Settled","Cancelled"]);
    } finally { store.close(); }
  }
  assert.throws(()=>kill({...cuts[3],checkpoint:cuts[2].checkpoint}),/changed the saved rows/);
  assert.throws(()=>kill({...cuts[3],claim:cuts[1].claim}),/changed the interrupted claim/);
});

test("changed host order and a wrong second deadline both fail", t=>{
  const f = fixture(t,shipping), host = "runtime/src/sqlite-store.ts";
  f.mutate(host,"      return claims;",'      return this.bootId==="first" ? claims.reverse() : claims;');
  f.run(/Timed batch did not hand off the ordered commands/);
  f.mutate(host,"          cmd.timeoutMs,",
    '          this.bootId==="first" && cmd.kind==="Carrier.release" ? cmd.timeoutMs+1 : cmd.timeoutMs,');
  f.run(/Outbox Carrier.release sample #3 changed timeoutMs from 4000 to 4001/);
});

test("different starts cannot be spliced, and the second date must match its actual attempt", t=>{
  const f = fixture(t,shipping), send = "if (path.trace.length===3) yield path;";
  f.mutate(timerModule,send,'if (operation==="Carrier.release") path.trace[0].init.order = "different"; '+send);
  const r = f.run();
  assert.ok(r.gaps.includes("Timed batch needs a confirmed dispatch for every write on the same path"));
  assert.equal(r.crashes,r.discovery.sites);
  assert.deepEqual(r.retiredWrites,[]);
  f.mutate(timerModule,send,'if (operation==="Carrier.release") sample.attemptId++; '+send);
  f.run(/Timed handoff disagreed with the confirmed dispatch/);
});

test("three writes include both later recipients before the local cancellations", t=>{
  const source = shipping
    .replace("\n}\nexternal Accounts",`
  send note(order: String, timeout: Duration, safe_until: Instant) -> Sent | Expired | TimedOut | UncertainCrash
}
external Accounts`)
    .replace("send Carrier.release",`send Desk.note(order, timeout: 2s, safe_until: p.until)
            send Carrier.release`)
    .replace("on Carrier.release::Sent",`on Desk.note::{Sent | Expired | TimedOut | UncertainCrash} => stay Sending
    on Carrier.release::Sent`);
  const r = fixture(t,source).run();
  const [batch] = r.discovery.replyPaths.timedBatches;
  assert.equal(r.crashes,r.discovery.sites+7);
  assert.deepEqual(r.retiredWrites.map(x=>[x.operation,x.attemptId]),[["Desk.note",3],["Carrier.release",4]]);
  assert.deepEqual(batch.writes.map(w=>r.cases[w.afterCase].saved.writes.length),[1,2,3]);
});

test("different lanes can reach the same recipient with identical bodies", t=>{
  const source = shipping
    .replace("-> Paid | Expired | TimedOut | UncertainCrash","$& lanes(first, second)")
    .replace(/external Carrier \{[^}]*\}/,"").replace("uses Desk, Accounts, Carrier","uses Desk, Accounts")
    .replaceAll("Accounts.charge","Accounts.charge.first")
    .replaceAll("Carrier.release","Accounts.charge.second").replace("second::Sent","second::Paid");
  const r = fixture(t,source).run();
  const [retired] = r.retiredWrites, row = r.cases[retired.caseIndex];
  assert.equal(retired.operation,"Accounts.charge.second");
  assert.equal(retired.other.event,"Accounts.charge.first::UncertainCrash");
  assert.equal(r.cases[retired.beforeCase].saved.writes[0].ordinary,1);
  assert.deepEqual(row.saved.writes,[{kind:"Accounts.charge",payload:retired.payload,ordinary:2,idempotent:1}]);
  assert.deepEqual(row.recovery.transportCopy,{...row.saved.writes[0],ordinary:3});
});

test("a repeated route has no separate confirmed date for each attempt", t=>{
  const line = "send Accounts.charge(order, p.code, timeout: 3s, safe_until: p.until)";
  const r = fixture(t,shipping.replace(line,line+"\n            "+line)).run();
  assert.ok(r.gaps.includes("Timed batch needs distinct write routes with future cutoffs"));
  assert.equal(r.crashes,r.discovery.sites);
  for (const op of routes) assert.ok(r.gaps.includes("No interrupted send for "+op));
});

test("an ignored second answer cannot stand for a fully settled timer pump", t=>{
  const r = fixture(t,shipping.replace("Paid => stay Sending","Paid => enter Cancelled")).run();
  const [batch] = r.discovery.replyPaths.timedBatches;
  assert.equal(r.crashes,r.discovery.sites+4);
  assert.equal(batch.committedCase,undefined);
  assert.ok(r.gaps.includes("Not all simulated replies settled after the timed batch"));
  assert.ok(r.gaps.includes("No recorded transition for Carrier.release::Sent"));
});

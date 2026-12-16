import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = stripped("04-bench/exp2-payout/payout.gamma");
const payout = "Bank.bank_payout", miss = "Bank.bank_lookup::NotFound";
const budget = "Checks.cancel_budget", compliance = "Checks.cancel_compliance";
const find = (report,event,operation) => report.rows.find(r => r.event === event && r.operation === operation);

function fixture(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-route-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"entry.gamma");
  writeFileSync(file,text);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  return {dir,file};
}

// Independent replay using the public store. Keep the sibling outstanding
// when the first answer is delivered. Its timeout must be measured from
// the actual claim, and the new write must first exist after the last step.
function confirm(machine,side) {
  let now = 0;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>now});
  try {
    const id = "sample", calls = new Map();
    const saved = db.db.prepare("SELECT status,payload_json FROM outbox WHERE instance_id=? AND attempt_id=?");
    function claim() {
      for (const c of db.claimPendingOutbox(id,now,machine.protocol.command)) {
        assert.ok(!calls.has(c.attemptId));
        calls.set(c.attemptId,{...c,atMs:now});
      }
    }
    for (const [i,{init,event,atMs}] of side.inputs.entries()) {
      if (event?.attemptId) claim();
      if (i === side.inputs.length-1) assert.equal(saved.get(id,side.write.attemptId),undefined);
      now = atMs;
      if (init) { db.createInstance(machine,id,init); continue; }
      if (event.timerId) {
        const [due] = db.findDueTimers(id,now);
        assert.deepEqual([event.kind,event.timerId,event.payload.at],[due.name,due.timerId,due.dueAtMs]);
      } else if (event.attemptId) {
        const c = calls.get(event.attemptId);
        assert.deepEqual([event.kind.split("::")[0],event.claimGen],[c.kind,c.claimGen]);
        if (event.kind.endsWith("::TimedOut")) assert.equal(now,c.atMs+c.timeoutMs);
        else assert.ok(now < c.atMs+c.timeoutMs);
      }
      const step = db.dispatchEvent(machine,id,event);
      assert.ok(step.accepted && !step.duplicate && !step.deferred);
    }
    claim();
    for (const c of [side.request,side.write]) {
      assert.deepEqual(calls.get(c.attemptId),c);
      const row = saved.get(id,c.attemptId);
      assert.equal(row.status,c === side.request ? "Settled" : "Dispatched");
      assert.deepEqual(JSON.parse(row.payload_json),c.payload);
    }
  } finally { db.close(); }
}

test("a completed cancellation permits a new sibling retry, and a negative lookup can lead to a delayed payment",async t => {
  const {dir,file} = fixture(t,source);
  const result = invoke(dir,gamma,["review",file,"--json"]);
  assert.equal(result.status,0,result.stderr);
  const {currentExchanges:r,currentExecutions} = JSON.parse(result.stdout).evidence;
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.afterInput.excluded.length,8);
  assert.ok(r.explored.routes >= 3 && r.explored.routeMoves <= r.bounds.frontier);
  assert.ok(r.explored.decisions <= r.bounds.decisions && r.explored.replays <= r.bounds.replays);
  const {machine} = await program(gamma,file);
  for (const [first,second,a,b] of [[budget,compliance,3,4],[compliance,budget,4,3]]) {
    const answer = first+"::Drained";
    assert.equal(find(r,answer,first).reachability,"excluded");
    const side = find(r,answer,second).example;
    assert.deepEqual(side.inputs.slice(1).map(x=>x.event.kind),["Cancel",answer,second+"::TimedOut"]);
    assert.deepEqual([side.request.attemptId,side.inputs[3].event.attemptId,side.write.attemptId],[a,b,5]);
    assert.equal(side.write.atMs,5000);
    assert.deepEqual(side.others.find(c=>c.attemptId===b).payload,side.write.payload);
    confirm(machine,side);
  }
  const pair = find(r,miss,payout).pairs[0];
  assert.equal(pair.from,"pendingGraph");
  assert.deepEqual(pair.before.request.payload,pair.after.request.payload);
  assert.deepEqual(pair.before.answer,pair.after.answer);
  assert.notEqual(pair.before.write.payload.amount,pair.after.write.payload.amount);
  for (const side of [pair.before,pair.after]) {
    assert.deepEqual(side.inputs.slice(-3).map(x=>[x.event.kind,x.atMs]),
      [[payout+"::TimedOut",10000],[miss,10000],["RetryNow",15000]]);
    assert.deepEqual([side.request.attemptId,side.write.attemptId],[4,5]);
    assert.deepEqual(side.others.find(c=>c.attemptId===3).payload,side.write.payload);
    confirm(machine,side);
  }

  // Keep a real earlier payment and a real pending cancellation, but
  // eliminate each new write. A crash is outside these runner scripts.
  const changed = source.replace("p.attempts >= 5","p.attempts >= 1")
    .replace("on Checks.cancel_compliance::{TimedOut | UncertainCrash} => {",
      "on Checks.cancel_compliance::TimedOut => stay Draining(d)\n    on Checks.cancel_compliance::UncertainCrash => {");
  writeFileSync(file,changed);
  const rejected = await exchanges(gamma,file,undefined,undefined,{samples:currentExecutions.authorityPairs.pairs});
  assert.equal(rejected.status,"analyzed",rejected.error);
  for (const row of [find(rejected,miss,payout),find(rejected,budget+"::Drained",compliance)]) {
    assert.equal(row.reason,"No matching write confirmed in SQLite");
    assert.ok(!row.example && !row.pairs && row.fields.every(f=>f.status==="open"));
  }
  assert.ok(find(rejected,compliance+"::Drained",budget).example);
});

// Unrelated read/write race. A dozen harmless caller events crowd the
// short backward prefixes. The pending graph still leads to the retry.
const pings = Array.from({length:12},(_,i) => "Ping"+i);
const survey = `module Survey
version 1
external Records {
  send readonly read(ref: String, timeout: Duration) -> Ready | TimedOut
  send write(ref: String, timeout: Duration) -> Ack | TimedOut | UncertainCrash
}
event { ${pings.join(" ")} }
states v1 { Pending terminal Done }
machine Survey(ref: String) uses Records {
  init() => {
    send Records.read(ref, timeout: 2s)
    send Records.write(ref, timeout: 7s)
    enter Pending
  }
  state Pending {
    ${pings.map(x=>"on "+x+" => stay Pending").join("\n    ")}
    on Records.read::{Ready | TimedOut} => stay Pending
    on Records.write::Ack => enter Done
    on Records.write::{TimedOut | UncertainCrash} => {
      send Records.write(ref, timeout: 7s)
      stay Pending
    }
  }
}`;

test("a stay preserves an unrelated write, while entry retires it",async t => {
  const {file} = fixture(t,survey);
  const r = await exchanges(gamma,file);
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.explored.routes,1);
  const side = r.rows[0].example;
  assert.deepEqual(side.inputs.slice(1).map(i=>i.event.kind),["Records.read::Ready","Records.write::TimedOut"]);
  assert.deepEqual([side.write.attemptId,side.write.atMs],[3,7000]);
  confirm((await program(gamma,file)).machine,side);
  writeFileSync(file,survey.replace("Ready | TimedOut} => stay","Ready | TimedOut} => enter"));
  const no = await exchanges(gamma,file);
  assert.equal(no.rows[0].reachability,"excluded");
  assert.ok(!no.rows[0].example);
});

test("a different adapter deadline or changed saved request invalidates the observation",async t => {
  const {file} = fixture(t,survey);
  const store = SqliteGammaStore.prototype, claim = store.claimPendingOutbox;
  for (const target of ["adapter","store"]) {
    let changed = 0;
    t.mock.method(store,"claimPendingOutbox",function(...args) {
      const rows = claim.apply(this,args);
      for (const row of rows) if (row.attemptId === 3) {
        if (target === "adapter") row.timeoutMs++;
        else this.db.prepare("UPDATE outbox SET payload_json='{}' WHERE instance_id=? AND attempt_id=?")
          .run(row.instanceId,row.attemptId);
        changed++;
      }
      return rows;
    });
    const stale = await exchanges(gamma,file);
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(stale.status,"unverified");
    assert.match(stale.error,/Different saved or dispatched/);
    assert.ok(!stale.rows[0].example);
  }
});

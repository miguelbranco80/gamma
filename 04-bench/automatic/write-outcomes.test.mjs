// A separate host test controls the recipient commit and reopens the
// writer database. Discovery gets only the Gamma file and generated data.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { SqliteGammaStore,createRunner } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { writeOutcomes } from "../../compiler/bin/model/write-outcomes.mjs";
import { invoke,stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const base = `module Notebook
version 1
event { Seal }
external Shelf {
  send shelve(doc: String,timeout: Duration) -> Stored | Refused | TimedOut | UncertainCrash
  send readonly check(doc: String,timeout: Duration) -> Found | Absent | TimedOut
}
states v1 { Writing Checking terminal Filed terminal Done terminal Hold terminal Open }
machine Notebook() uses Shelf {
  init() => {
    send Shelf.shelve("blue",timeout: 1s)
    enter Writing
  }
  state Writing {
    ignore Seal
    on Shelf.shelve::Stored => enter Done
    on Shelf.shelve::Refused => enter Open
    on Shelf.shelve::{TimedOut | UncertainCrash} => {
      send Shelf.check("blue",timeout: 1s)
      enter Checking
    }
  }
  state Checking {
    ignore Seal
    on Shelf.check::Found => enter Done
    on Shelf.check::{Absent | TimedOut} => enter Hold
  }
}
view v1 -> String { Writing | Checking => "active" Filed => "filed" Done => "done" Hold => "hold" Open => "open" }`;
const direct = base.replace("ignore Seal","on Seal => enter Filed");
const later = base.replace("state Checking {\n    ignore Seal","state Checking {\n    on Seal => enter Filed");

function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-answers-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  function review() {
    const p = invoke(dir,gamma,["review",file,"--out","review"]);
    const report = JSON.parse(readFileSync(join(dir,"review/report.json")));
    return { status:report.status,sample:report.evidence.writeOutcomes,text:p.stdout };
  }
  return { file,dir,review };
}

async function inspect(file,digest) {
  const groups = new Map([["test",[[{ init:{},atMs:0 }]]]]);
  return writeOutcomes(gamma,file,digest ?? (await compile(gamma,file)).digest,{ groups,gaps:new Set() });
}

async function independent(machine,path,save,interrupt) {
  const recipient = new DatabaseSync(":memory:");
  recipient.exec("CREATE TABLE tickets(doc TEXT)");
  let store,runner,held,round;
  function start(bootId) {
    store = new SqliteGammaStore({ dbPath:path,bootId,nowMs:() => 100 });
    runner = createRunner(machine,store,{ execSend(claim) {
      assert.deepEqual(claim.payload,{ doc:"blue" });
      if (!claim.readonly && save) recipient.prepare("INSERT INTO tickets VALUES (?)").run(claim.payload.doc);
      held = { claim,...Promise.withResolvers() };
      return held.promise;
    } });
  }
  try {
    start("first");
    runner.create("book",{});
    round = runner.pump("book");
    await setImmediate();
    assert.equal(held.claim.kind,"Shelf.shelve");
    if (interrupt) {
      held.reject(new Error("lost"));
      await assert.rejects(round,/lost/);
      store.close();
      start("second");
      round = runner.pump("book");
      await setImmediate();
      assert.equal(held.claim.kind,"Shelf.check");
    }
    const before = runner.getState("book").state.tag;
    assert.equal(runner.dispatch("book",{ kind:"Seal" }).accepted,true);
    const after = runner.getState("book").state.tag;
    held.resolve({ tag:interrupt ? "Found" : "Stored" });
    await round;
    assert.equal(runner.getState("book").state.tag,"Filed");
    const rows = store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(r => r.status);
    return { before,after,rows,docs:recipient.prepare("SELECT doc FROM tickets").all().map(r => r.doc) };
  } finally { recipient.close(); store?.close(); }
}

test("the same caller decision ends with zero or one durable record after a handoff or a lost reply",async t => {
  for (const [source,interrupt] of [[direct,false],[later,true]]) {
    const { file,dir,review } = fixture(t,source);
    const { status,sample:r,text } = review();
    assert.equal(status,"analyzed",text);
    assert.equal(r.status,"sampled",r.error);
    assert.equal(r.callers.length,1);
    const [{ write,ending,noRecord,recorded }] = r.callers;
    assert.deepEqual([write.kind,write.attemptId,write.claimGen],["Shelf.shelve",1,1]);
    assert.deepEqual(ending,{ tag:"Filed",views:{ v1:"filed" } });
    assert.deepEqual(noRecord.records,[]);
    assert.deepEqual(recorded.records,[{ method:"Shelf.shelve",payload:{ doc:"blue" } }]);
    assert.deepEqual(noRecord.inputs,recorded.inputs);
    assert.equal(noRecord.writeStatus,interrupt ? "Settled" : "Cancelled");
    assert.equal(noRecord.readStatus,interrupt ? "Cancelled" : undefined);
    assert.equal(noRecord.reboots.length,Number(interrupt));
    assert.deepEqual(noRecord.steps.map(x => x.event),interrupt ? ["Shelf.shelve::UncertainCrash","Seal"] : ["Seal"]);
    if (interrupt) assert.deepEqual([noRecord.read.kind,noRecord.read.attemptId,noRecord.read.boot],["Shelf.check",2,2]);
    assert.match(text,/Seal retired Shelf\.(shelve|check) → Filed/);
    const machine = (await compile(gamma,file)).bindings.notebookMachine;
    for (const save of [false,true]) {
      const actual = await independent(machine,join(dir,"store"+Number(save)),save,interrupt);
      assert.deepEqual(actual,{ before:interrupt ? "Checking" : "Writing",after:"Filed",
        rows:interrupt ? ["Settled","Cancelled"] : ["Cancelled"],docs:save ? ["blue"] : [] });
    }
  }
});

test("ignored callers, false branches, executable guards and stale programs supply no examples",async t => {
  let original;
  for (const source of [base,direct.replace("on Seal => enter Filed",
    "on Seal => if false { enter Filed } else { stay Writing }")]) {
    const { file } = fixture(t,source);
    const result = await inspect(file);
    assert.equal(result.status,"unreached");
    assert.deepEqual(result.callers,[]);
    original = result.program.digest;
  }
  const denied = fixture(t,direct+'\ncontract { enforce allowed on Shelf.shelve(page) => page == "red" }');
  const result = await inspect(denied.file);
  assert.equal(result.status,"unreached",result.error);
  assert.ok(result.gaps.includes("ContractError"));
  assert.equal((await inspect(denied.file,original)).status,"unverified");
  const permitted = fixture(t,direct+'\ncontract { enforce allowed on Shelf.shelve(page) => page == "blue" }');
  assert.equal((await inspect(permitted.file)).callers.length,1);
});

test("a changed adapter payload or a damaged retirement cannot certify a pair",async t => {
  const { file } = fixture(t,direct);
  const store = SqliteGammaStore.prototype;
  const { claimPendingOutbox,dispatchEvent } = store;
  const claim = t.mock.method(store,"claimPendingOutbox",function(...args) {
    const calls = claimPendingOutbox.apply(this,args);
    calls[0].payload.doc = "other";
    return calls;
  });
  const drift = await inspect(file);
  claim.mock.restore();
  assert.equal(drift.status,"unreached");
  assert.ok(drift.gaps.includes("Could not confirm the live handoff"));
  t.mock.method(store,"dispatchEvent",function(...args) {
    const result = dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET claim_gen=claim_gen+1 WHERE status='Cancelled'");
    return result;
  });
  const damaged = await inspect(file);
  assert.equal(damaged.status,"unreached");
  assert.ok(damaged.gaps.includes("The matching attempt was not retired"));
});

test("a timeout can leave a live read even when crash recovery takes another route",async t => {
  const { file } = fixture(t,later.replace("on Shelf.shelve::{TimedOut | UncertainCrash}",
    "on Shelf.shelve::UncertainCrash => enter Hold\n    on Shelf.shelve::TimedOut"));
  const r = await inspect(file);
  assert.equal(r.status,"sampled",JSON.stringify(r.gaps));
  const { recorded } = r.callers[0];
  assert.deepEqual(recorded.inputs.map(i => [i.event.kind,i.atMs]),[["Shelf.shelve::TimedOut",1000],["Seal",1000]]);
  assert.deepEqual(recorded.reboots,[]);
  assert.equal(recorded.read.atMs,1000);
});

test("a changed recipient record cannot stand in for the observed write",async t => {
  const { file } = fixture(t,direct);
  const { prepare } = DatabaseSync.prototype;
  t.mock.method(DatabaseSync.prototype,"prepare",function(sql) {
    return prepare.call(this,sql.replace("INSERT INTO received VALUES (?,?)",
      "INSERT INTO received VALUES (?,replace(?,'blue','red'))"));
  });
  const result = await inspect(file);
  assert.equal(result.status,"unreached");
  assert.ok(result.gaps.includes("Recipient differs from the queued write"));
});

test("the stripped payout ignores the caller in both windows, changing either handler produces its own example",t => {
  const payout = stripped("04-bench/exp2-payout/payout.gamma");
  for (const state of [null,"Paying","Reconciling"]) {
    const change = "  state " + state + "(p) {\n    ignore Cancel, Approve";
    const variant = state ? payout.replace(change,
      "  state " + state + "(p) {\n    on Cancel => enter Cancelled\n    ignore Approve") : payout;
    const { dir,review } = fixture(t,variant);
    writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
    const { status,sample,text } = review();
    assert.equal(status,"analyzed",text);
    if (!state) { assert.deepEqual(sample.callers,[]); continue; }
    assert.equal(sample.callers.length,1,text);
    const [{ write,ending,recorded }] = sample.callers;
    assert.equal(write.kind,"Bank.bank_payout");
    assert.equal(write.attemptId,3);
    assert.equal(ending.tag,"Cancelled");
    assert.equal(recorded.inputs.at(-1).event.kind,"Cancel");
    assert.equal(recorded.read?.kind,state === "Paying" ? undefined : "Bank.bank_lookup");
    assert.deepEqual(recorded.records,[{ method:write.kind,payload:write.payload }]);
  }
});

const overlap = base.replace("on Shelf.shelve::{TimedOut | UncertainCrash}",
  "on Shelf.shelve::UncertainCrash => enter Open\n    on Shelf.shelve::TimedOut");

test("a normal answer with no record and a lost answer after a commit end in the same terminal view",async t => {
  const { sample:r,status,text } = fixture(t,overlap).review();
  assert.equal(status,"analyzed",text);
  assert.equal(r.answers.length,1,text);
  assert.deepEqual(r.callers,[]);
  const [{ start,write,ending,noRecord,recorded }] = r.answers;
  assert.deepEqual(start.calls,[write]);
  assert.deepEqual(ending,{ tag:"Open",views:{ v1:"open" } });
  assert.deepEqual(noRecord.inputs.map(i => i.event.kind),["Shelf.shelve::Refused"]);
  assert.deepEqual(recorded.inputs.map(i => i.event.kind),["Shelf.shelve::UncertainCrash"]);
  assert.deepEqual(noRecord.records,[]);
  assert.deepEqual(recorded.records,[{ method:"Shelf.shelve",payload:{ doc:"blue" } }]);
  assert.equal(recorded.reboots.length,1);
  assert.equal(noRecord.reboots.length,0);
  assert.equal(noRecord.writeStatus,"Settled");
  assert.equal(recorded.writeStatus,"Settled");
  assert.match(text,/Refused with no record and Shelf.shelve::UncertainCrash with one record/);
  assert.match(text,/Same terminal answer → Open/);
});

test("same terminal tag with different published values, a distinguishing tag and a rejected reply stay separate",async t => {
  const split = overlap.replace("terminal Open }","terminal Open(Bool) }")
    .replace("Refused => enter Open","Refused => enter Open(false)")
    .replace("UncertainCrash => enter Open","UncertainCrash => enter Open(true)")
    .replace('Open => "open"','Open(x) => if x { "unknown" } else { "open" }');
  const blocked = overlap.replace("Stored | Refused |","Stored | Refused(String) |")
    .replace("::Refused =>","::Refused(reason) =>") +
    "\ncontract { enforce guard on Shelf.shelve::Refused(doc,reason) => reason != reason }";
  for (const source of [split,blocked,overlap.replace("UncertainCrash => enter Open","UncertainCrash => enter Hold")]) {
    const r = await inspect(fixture(t,source).file);
    assert.equal(r.status,"unreached",r.error);
    assert.deepEqual(r.answers,[]);
    if (source === blocked) assert.ok(r.gaps.includes("ContractError"));
  }
  const hidden = split.replace('if x { "unknown" } else { "open" }','"open"');
  assert.equal((await inspect(fixture(t,hidden).file)).answers.length,1);
});

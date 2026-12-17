import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {setImmediate} from "node:timers/promises";
import {RequestConflictError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedFinalReads,finalReadLines,finalReads,terminalRule} from "../../compiler/bin/model/final-reads.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";

const file=name=>resolve(import.meta.dirname,name);
const gamma=file("../../compiler/bin/gamma"), race=file("lanes/race.gamma");
const json=x=>JSON.parse(JSON.stringify(x));
function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-final-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function fixture(t,source) {
  const path=join(temp(t),"main.gamma");
  writeFileSync(path,source);
  return path;
}
async function analyze(path,tables=false) {
  const plan=inductionPlan(gamma,path,undefined,{views:true}), {digest}=plan;
  const e={readSafety:await readSafety(gamma,path,digest)};
  if (tables) e.replyTables=await replyTables(gamma,path,digest,plan);
  e.finalReads=await finalReads(gamma,path,digest,e);
  return {plan,digest,e,x:checkedFinalReads(json(e),digest)};
}

test("real terminals from fresh guarded histories survive changed callers, duplicates and abandoned writes",async ()=>{
  for (const [name,tags,labels,crash] of [
    ["../sprint/packet/baseline",["CheckDesk","Posted","Rejected"],["Posted","Rejected","Check desk"],"CheckDesk"],
    ["../gallery/packet/baseline",["Declined","Live","Unconfirmed","Withdrawn"],
      ["Withdrawn","Declined","Check gallery","Live"],"Unconfirmed"],
    ["lanes/race",["Left","Right","Stopped"],["left","right","stopped"]],
    ["../exp6-first-use/repairs/main",["Declined","Finished"],["declined","finished"]],
  ]) {
    const {e,digest,x}=await analyze(file(name+".gamma"),true);
    assert.ok(x,e.finalReads.error);
    assert.deepEqual(x.rule.terminal,tags);
    const {samples,gaps,unobserved}=x.replay;
    assert.deepEqual(gaps,[]);
    assert.deepEqual(unobserved,[]);
    assert.deepEqual(samples.map(s=>s.state.tag).sort(),tags);
    const [{visibility:v}]=x.versions;
    assert.equal(v.status,"separated");
    assert.deepEqual(v.finished,labels);
    for (const s of samples) {
      assert.equal(s.reboots.length,Number(s.state.tag===crash));
      assert(s.comparisons>10);
      if (x.machine!=="Race") {
        assert(s.changed);
        assert.notDeepEqual(s.changed,s.trace[0].init);
        assert(s.attempts.some(a=>a.changed &&
          JSON.stringify(a.event)!==JSON.stringify(a.changed)));
      }
    }
    if (x.machine==="Rally") {
      const posted=samples.find(s=>s.state.tag==="Posted");
      assert.deepEqual(posted.views.v1,{status:"Posted",attempt:posted.state.value.attempt,millis:posted.state.value.millis});
      assert(posted.retired.some(r=>r.timerId===1 && r.kind==="Finish"));
    }
    if (x.machine==="Excerpt") {
      const live=samples.find(s=>s.state.tag==="Live");
      assert.deepEqual(live.views.v1,{status:"Live",link:live.state.value});
    }
    assert.match(finalReadLines(e,digest)[0],/terminal commit.*restarts/);
    const [line]=finalReadLines(e,digest,true);
    assert(line.length<=126 && line.includes("same instance"));
  }
});

const bag=`module Bag
version 1
event { Change { count: Nat } Finish }
states v1 { Open(Nat) terminal Closed(Nat) terminal Never(Nat) }
machine Bag(seed: Nat) {
  init() => enter Open(seed)
  state Open(n) {
    on Change(e) => stay Open(e.count)
    on Finish => enter Closed(n)
  }
}
view v1 -> Nat { Open(n) => n Closed(n) => n Never(n) => n }
view v2 -> String { Open => "ready" Closed => "done" Never => "absent" }`;

test("a stable result can hide completion and the declared terminal arm can be unreachable",async t=>{
  const path=fixture(t,bag+`
view v3 -> Nat { Open(n) => n Closed(n) => n + 1 Never(n) => n }`);
  const {e,digest,x}=await analyze(path);
  assert.deepEqual(x.versions.map(v=>[v.view,v.visibility.status]),[["v1","open"],["v2","separated"]]);
  assert.deepEqual(x.open,["v3"]);
  assert.deepEqual(x.replay.unobserved,["Never"]);
  assert.deepEqual(x.rule.entries.map(r=>r.to),["Closed"]);
  assert.equal(x.replay.samples.length,1);
  const notes=finalReadLines(e,digest);
  assert.match(notes[0],/preserve v1, v2 for the same instance/);
  assert.deepEqual(notes.filter(s=>s.includes("v3")),["  Whole answer left open for v3."]);
  assert(!finalReadLines(e,digest,true).join(" ").includes("v3"));
  const {bindings:b}=await compile(gamma,path);
  const c=b.createBag({db:":memory:",externals:{}});
  try {
    const n=Number.MAX_SAFE_INTEGER;
    c.create("a",{seed:n});
    assert.equal(b.bagViews.v1(c.get("a").state),n);
    c.finish("a");
    assert.equal(b.bagViews.v1(c.get("a").state),n);
    assert.equal(b.bagViews.v2(c.get("a").state),"done");
    assert.throws(()=>b.bagViews.v3(c.get("a").state),/safe integer/);
  } finally { await c.close(); }
});

test("tampered reads, proofs, source inventories and examples cannot support publication",async t=>{
  const path=fixture(t,bag), {plan,e,digest,x}=await analyze(path);
  assert(x);
  for (const edit of [
    a=>a.readSafety.versions[0].arms.pop(),
    a=>a.finalReads.versions[0].proof="stale",
    a=>a.finalReads.versions[1].visibility.finished.push("ready"),
    a=>a.finalReads.rule.terminal.shift(),
    a=>a.finalReads.rule.entries.pop(),
    a=>a.finalReads.replay.samples[0].views.v1++,
    a=>a.finalReads.replay.samples[0].trace.pop(),
    a=>a.finalReads.rules="",
  ]) {
    const copy=json(e);
    edit(copy);
    assert.deepEqual(finalReadLines(copy,digest),[]);
  }
  assert.equal(checkedFinalReads(e,"other"),undefined);
  const p=await enforcedProgram(gamma,path), fresh=await enforcedProgram(gamma,path,p);
  assert.deepEqual(terminalRule(plan,p,fresh),x.rule);
  const missing=structuredClone(plan);
  missing.handlers.pop();
  assert.throws(()=>terminalRule(missing,p,fresh),/inventory/);
  const altered={...fresh,machine:{...fresh.machine,step(){ throw Error("different"); }}};
  assert.throws(()=>terminalRule(plan,p,altered),/Changed generated/);
  assert.throws(()=>terminalRule(plan,altered,altered),/terminal decision/);
  const other=fixture(t,bag.replace("Closed(n) => n","Closed(n) => 42"));
  assert.equal((await finalReads(gamma,other,digest,e)).status,"open");
  const local=await analyze(file("../exp4-payments/payout.gamma"));
  assert.equal(local.x,undefined);
  assert.match(local.e.finalReads.reason,/local task/);
});

test("an extra write by the store after accepting a terminal caller contradicts the claim",async t=>{
  const deliver=SqliteGammaStore.prototype.dispatchEvent;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(m,id,event) {
    const result=deliver.call(this,m,id,event);
    if (event.eventId==="final-0") this.db.prepare("UPDATE envelopes SET ver=ver+1 WHERE id=?").run(id);
    return result;
  });
  const {e,x}=await analyze(fixture(t,bag));
  assert.equal(x,undefined);
  assert.equal(e.finalReads.status,"disagreement");
  assert.match(e.finalReads.error,/changed after completion/);
});

test("one queued change completes the instance and later queued input stays historical",async t=>{
  const source=`module Inbox
version 1
event { Change { count: Nat } Unlock }
states v1 { Held Ready terminal Closed(Nat) }
machine Inbox {
  init() => enter Held
  state Held { defer Change on Unlock => enter Ready }
  state Ready { ignore Unlock on Change(e) => enter Closed(e.count) }
}
view v1 -> Nat { Held | Ready => 0 Closed(n) => n }`;
  const path=fixture(t,source), {x}=await analyze(path);
  assert.equal(x.rule.entries[0].from,"Ready");
  const {bindings:b}=await compile(gamma,path),db=join(temp(t),"deferred.db");
  const open=()=>b.createInbox({db,exclusiveRecovery:true,externals:{}});
  let c=open();
  try {
    c.create("i",{});
    assert(c.change("i",{count:11}).deferred);
    assert(c.change("i",{count:22}).deferred);
    c.unlock("i");
    assert.equal(b.inboxViews.v1(c.get("i").state),11);
  } finally { await c.close(); }
  c=open();
  try {
    c.store.upgrade(b.inboxMachine);
    c.unlock("i");
    c.change("i",{count:33});
    await c.runner.pump("i");
    assert.equal(b.inboxViews.v1(c.get("i").state),11);
    const rows=c.store.db.prepare("SELECT event_json FROM deferred_inbox").all();
    assert.deepEqual(rows.map(r=>JSON.parse(r.event_json)),[{kind:"Change",payload:{count:22}}]);
  } finally { await c.close(); }
});

test("the keyed service handles admission separately from its machine's final answer",async t=>{
  const path=file("../../compiler/starter/main.gamma"), {x}=await analyze(path);
  assert.equal(x.role,"task");
  assert.equal(x.replay.status,"unsupported");
  const {bindings:b}=await compile(gamma,path),db=join(temp(t),"dispatch.db");
  const unused=()=>assert.fail("unexpected desk call");
  const open=()=>b.openDispatch({db,externals:{Desk:{check:unused,issue:unused,lookup:unused}}});
  let service=open();
  try {
    const ticket=service.for("office").submit("P",{parcel:"a"});
    assert(ticket.cancel());
    assert.equal(ticket.status("v1"),"Cancelled");
  } finally { await service.close(); }
  service=open();
  try {
    const office=service.for("office");
    assert.equal(office.submit("P",{parcel:"a"}).status("v1"),"Cancelled");
    assert.throws(()=>office.submit("P",{parcel:"b"}),RequestConflictError);
    assert.equal(office.resume("P").status("v1"),"Cancelled");
    assert.equal(await service.step(),0);
  } finally { await service.close(); }
});

// Independent of the trace sampler. Real managed sends from both lanes
// are abandoned. Two generations and a late sibling then face one winner.
test("recovery can repeat both reads, but the losing and stale replies cannot change the winner",async t=>{
  const db=join(temp(t),"race.db"), {bindings:b}=await compile(gamma,race);
  const calls=[], second=Promise.withResolvers();
  const open=boot=>b.createRace({db,bootId:"race-"+boot,exclusiveRecovery:true,externals:{Api:{
    async read({key},ctx) {
      calls.push([key,ctx.attemptId,ctx.claimGen]);
      if (boot===1) throw Error("abandoned");
      if (key==="second") return second.promise;
      return {tag:"Ready"};
    },
  }}});
  let c=open(1);
  try {
    c.create("r",{});
    await assert.rejects(c.runner.pump("r"),/abandoned/);
    assert.equal(b.raceViews.v1(c.get("r").state),"pending");
  } finally { await c.close(); }
  c=open(2);
  const pump=c.runner.pump("r");
  try {
    await setImmediate();
    const result=c.get("r");
    assert.equal(b.raceViews.v1(result.state),"left");
    second.resolve({tag:"Ready"});
    assert.equal((await pump).abandonedRecovered,2);
    assert.deepEqual(c.get("r"),result);
  } finally { second.resolve({tag:"Ready"}); await pump; await c.close(); }
  c=open(3);
  try {
    const saved=c.get("r");
    for (const claimGen of [1,2]) {
      const old=c.runner.dispatch("r",{kind:"Api.read.right::Ready",attemptId:2,claimGen});
      assert.equal(old.duplicate,true);
    }
    assert(c.stop("r",{eventId:"end"}).accepted);
    assert(c.stop("r",{eventId:"end"}).duplicate);
    assert.deepEqual(c.get("r"),saved);
    assert.equal(b.raceViews.v1(saved.state),"left");
    await c.runner.pump("r");
    assert.deepEqual(calls,[["first",1,1],["second",2,1],["first",1,2],["second",2,2]]);
  } finally { await c.close(); }
});

test("one logical revision can read differently with another host, build, tampered data or migration",async t=>{
  const load=async source=>(await compile(gamma,fixture(t,source))).bindings;
  const b=await load(bag), altered=await load(bag.replace("Closed(n) => n","Closed(n) => 42"));
  const schema=bag.match(/^states v1 .*$/m)[0];
  const upgraded=await load(bag.replace("version 1","version 2").replace(schema,
    schema+"\n"+schema.replace("v1","v2")+"\nmigrate v1 -> v2 { Open(n) => Open(n) Closed(n) => Closed(7) Never(n) => Never(n) }"));
  const db=join(temp(t),"bag.db");
  const open=code=>code.createBag({db,exclusiveRecovery:true,externals:{}});
  let c=open(b);
  try {
    c.create("a",{seed:14});
    c.finish("a");
    assert.equal(b.bagViews.v1(c.get("a").state),14);
    assert.equal(c.get("a").version,2);
  } finally { await c.close(); }
  c=open(altered);
  try {
    assert.equal(c.get("a").version,2);
    assert.equal(altered.bagViews.v1(c.get("a").state),42);
  } finally { await c.close(); }
  c=open(b);
  try {
    assert.equal(b.bagViews.v1(c.get("a").state),14);
    const host=state=>b.bagViews.v1(state)+1;
    assert.equal(host(c.get("a").state),15);
    c.store.db.prepare("UPDATE envelopes SET state_json=?").run(JSON.stringify({tag:"Closed",value:31}));
    c.store.upgrade(b.bagMachine);
    assert.equal(b.bagViews.v1(c.get("a").state),31);
    c.store.db.prepare("UPDATE envelopes SET is_terminal=0").run();
    assert.throws(()=>c.store.upgrade(b.bagMachine),/terminal flag/);
    c.store.db.prepare("UPDATE envelopes SET is_terminal=1, state_json=?").run(JSON.stringify({tag:"Closed",value:14}));
  } finally { await c.close(); }
  c=open(upgraded);
  try {
    c.store.upgrade(upgraded.bagMachine);
    assert.equal(c.get("a").version,2);
    assert.equal(c.get("a").schemaVer,2);
    assert.equal(upgraded.bagViews.v1(c.get("a").state),7);
  } finally { await c.close(); }
});

test("a public completion label must differ from every branch of a pending read",async t=>{
  const path=file("../depot/packet/baseline.gamma"), source=readFileSync(path,"utf8");
  const {x}=await analyze(path,true);
  const v=x.versions[0].visibility;
  assert.equal(v.status,"separated");
  assert.equal(v.field,"v1.instruction");
  assert.deepEqual(v.active,["Count","Second count","Third count","Filing"]);
  assert.deepEqual(v.finished,["Balanced","Call lead","Trace report","Filed"]);
  for (const text of ['"Filed"', 'other.badge']) {
    const changed=fixture(t,source.replace('"Third count"',text));
    const {x:next}=await analyze(changed);
    assert.equal(next.versions[0].visibility.status,"open");
  }
});

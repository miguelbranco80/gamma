import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {checkedRetryContrasts,retryContrast} from "../../compiler/bin/model/retry-contrast.mjs";
import {retryContrastLines,shortRetry} from "../../compiler/bin/model/retry-contrast-text.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
// A deliberate switch to the backup address is a useful positive control.
const pager=`module Pager
version 1
type Route { primary: String, fallback: String }
external Relay {
  send page(destination: String, timeout: Duration) -> Delivered | TimedOut | UncertainCrash
}
states v1 { Posting(Route) terminal Done }
machine Pager(address: Route) uses Relay {
  init() => {
    send Relay.page(address.primary, timeout: 11ms)
    enter Posting(address)
  }
  state Posting(saved) {
    on Relay.page::{Delivered | UncertainCrash} => enter Done
    on Relay.page::TimedOut => {
      send Relay.page(saved.fallback, timeout: 11ms)
      stay Posting(saved)
    }
  }
}
`;
const mirror=`module Mirror
version 1
type Route { primary: String, fallback: String }
external Directory {
  send readonly find(id: String, timeout: Duration) -> Hit | TimedOut
}
event { TryMirror }
states v1 { Looking(Route) Waiting(Route) terminal Done }
machine Mirror(address: Route) uses Directory {
  init() => {
    send Directory.find(address.primary, timeout: 7ms)
    enter Looking(address)
  }
  state Looking(saved) {
    ignore TryMirror
    on Directory.find::Hit => enter Done
    on Directory.find::TimedOut => enter Waiting(saved)
  }
  state Waiting(saved) after 13ms => Ready {
    on TryMirror => {
      send Directory.find(saved.fallback, timeout: 7ms)
      enter Looking(saved)
    }
    on Ready => {
      send Directory.find(saved.fallback, timeout: 7ms)
      enter Looking(saved)
    }
  }
}
`;

async function fixture(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-retry-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"sample.gamma");
  writeFileSync(file,source);
  const {digest,bindings}=await compile(gamma,file);
  const e={remoteRules:await remoteRules(gamma,file,digest)};
  assert.equal(e.remoteRules.status,"analyzed",e.remoteRules.error);
  const run=()=>retryContrast(gamma,file,digest,e);
  const report=JSON.parse(JSON.stringify(await run()??null));
  if (report) assert.ok(["sampled","open"].includes(report.status),report.error);
  const rows=checkedRetryContrasts(report,digest);
  const lines=retryContrastLines(report,digest);
  assert.equal(lines.length,rows.length);
  return {file,bindings,digest,e,run,report,rows,lines};
}

test("a deliberate fallback changes the destination with unchanged saved data",async t=>{
  const {report,rows,lines,digest}=await fixture(t,pager);
  assert.equal(report.explored.stores,2);
  const [{run,control,start,field}]=rows;
  assert.deepEqual(start.path,["address","primary"]);
  assert.deepEqual(field,{...start,path:["destination"]});
  assert.notEqual(field.before,field.after);
  for (const x of [run,control]) {
    assert.deepEqual(x.states,[x.inputs[0].init,x.inputs[0].init].map(v=>({tag:"Posting",value:v.address})));
    assert.deepEqual(x.calls.map(c=>[c.attemptId,c.atMs,c.payload.destination]),
      [[1,0,x.inputs[0].init.address.primary],[2,11,x.inputs[0].init.address.fallback]]);
    assert.deepEqual(x.requests.map(r=>r.status),["Settled","Dispatched"]);
    assert.deepEqual(x.inputs.slice(1),[{atMs:11,event:{kind:"Relay.page::TimedOut",attemptId:1,claimGen:1}}]);
  }
  assert.deepEqual(run.retry,control.retry);
  assert.deepEqual(control.first.payload,control.retry.payload);
  assert.match(lines[0],/Relay.page.destination.*timeout.*only start.address.primary.*saved Posting data matched/);
  assert.doesNotMatch(lines[0],/bug|mistake|wrong|should|guarantee/i);
  const {line}=shortRetry(report,digest);
  assert(line.length<=126);
  assert.match(line,/same Posting data on retry.*Changing start.address.primary.*this field on try 1 only/);
});

// This runner uses its own input values, clock, adapter and SQL queries.
// The contrast report supplies no instructions for what to send or when.
async function lookup(machine,manual,primary) {
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>now});
  const calls=[], states=[];
  const worker=createRunner(machine,db,{async execSend(c) {
    calls.push([c.attemptId,now,c.payload.id]);
    states.push(worker.getState("m").state);
    if (calls.length===1) {now=7;return {tag:"TimedOut"};}
    return {tag:"Hit"};
  }});
  try {
    worker.create("m",{address:{primary,fallback:"B"}});
    await worker.pump("m");
    assert.deepEqual(db.findDueTimers("m",20).map(x=>x.dueAtMs),[20]);
    if (manual) worker.dispatch("m",{kind:"TryMirror"});
    else now=20;
    await worker.pump("m");
    assert.deepEqual(calls,[[1,0,primary],[2,manual?7:20,"B"]]);
    assert.deepEqual(states,[0,1].map(()=>({tag:"Looking",value:{primary,fallback:"B"}})));
    const sql=db.db.prepare("SELECT status,payload_json FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(sql.map(r=>[r.status,JSON.parse(r.payload_json).id]),[["Settled",primary],["Settled","B"]]);
  } finally {db.close();}
}

test("a caller and the due timer produce distinct repeated read schedules",async t=>{
  const x=await fixture(t,mirror);
  assert.equal(x.rows.length,2);
  for (const manual of [true,false]) {
    const event=manual?"TryMirror":"Ready";
    const {run,control}=x.rows.find(r=>r.run.inputs[2].event.kind===event);
    for (const s of [run,control]) {
      assert.deepEqual(s.calls.map(c=>[c.atMs,c.readonly]),[[0,true],[manual?7:20,true]]);
      assert.deepEqual(s.states.map(v=>v.tag),["Looking","Waiting","Looking"]);
      assert.deepEqual(s.states[0],s.states[2]);
      assert.equal(s.inputs[2].event.timerId,manual?undefined:1);
    }
    assert.deepEqual(run.inputs.slice(1),control.inputs.slice(1));
    assert(x.lines.some(line=>line.includes("timeout and "+event)));
    for (const primary of ["A","B"]) await lookup(x.bindings.mirrorMachine,manual,primary);
  }
});

test("a one-line change can remove just the caller example",async t=>{
  const x=await fixture(t,mirror.replace("saved.fallback","saved.primary"));
  assert.equal(x.rows.length,1);
  assert.equal(x.rows[0].run.inputs[2].event.kind,"Ready");
});

test("identical retries, changed saved data and a refused retry supply no comparison",async t=>{
  const same=pager.replace("saved.fallback","saved.primary");
  const moved=pager.replace("stay Posting(saved)","enter Posting(Route { primary: saved.fallback, fallback: saved.primary })");
  const guarded=pager+"contract { enforce own on Relay.page(sent) => sent == address.primary }\n";
  for (const source of [same,moved,guarded]) {
    const x=await fixture(t,source);
    assert.deepEqual(x.lines,[]);
    if (source===guarded) assert(x.report.gaps.includes("ContractError"));
  }
});

test("equal numeric and Boolean seeds can hide a different retry",async t=>{
  for (const type of ["Nat","Bool"]) {
    const x=await fixture(t,pager.replaceAll("String",type));
    const [{run,control,field}]=x.rows;
    assert.equal(typeof field.before,type==="Nat"?"number":"boolean");
    assert.notDeepEqual(run.first.payload,run.retry.payload);
    assert.deepEqual(control.first.payload,control.retry.payload);
    assert.deepEqual(run.retry,control.retry);
  }
});

test("a queued retry at its dispatch cutoff supplies no handoff",async t=>{
  const expired=pager.replace("timeout: Duration","timeout: Duration, safe_until: Instant")
    .replace("Delivered | TimedOut","Delivered | Expired | TimedOut")
    .replace("Delivered | UncertainCrash","Delivered | Expired | UncertainCrash")
    .replace("timeout: 11ms)","timeout: 11ms, safe_until: now + 11ms)")
    .replace("timeout: 11ms)","timeout: 11ms, safe_until: now)");
  const x=await fixture(t,expired);
  assert.equal(x.report.status,"open");
  assert.deepEqual(x.rows,[]);
});

test("selection is independent of names and timeout duration",async t=>{
  const x=await fixture(t,pager.replaceAll("Relay","Bell").replaceAll("page","ring")
    .replaceAll("Posting","Sending").replaceAll("11ms","2s"));
  assert.match(x.lines[0],/Bell.ring.destination.*saved Sending data matched/);
  assert.equal(x.rows[0].run.retry.atMs,2000);
});

test("a stale hint, result, source or control history cannot supply evidence",async t=>{
  const {run,digest,e,file,report}=await fixture(t,pager);
  assert.deepEqual(checkedRetryContrasts(report,"stale"),[]);
  for (const key of ["run","control"]) {
    const copy=structuredClone(report);
    copy.rows[0][key].retry.atMs++;
    assert.deepEqual(retryContrastLines(copy,digest),[]);
    assert.equal(shortRetry(copy,digest),undefined);
  }
  const sample=e.remoteRules.rows.at(-1).examples[0];
  sample.inputs[0].atMs++;
  assert.equal(await run(),undefined);
  sample.inputs[0].atMs--;
  writeFileSync(file,pager.replace("saved.fallback","saved.primary"));
  assert.equal((await run()).status,"unverified");
});

test("a changed adapter argument on the control run invalidates the pair",async t=>{
  const x=await fixture(t,pager);
  const {checkHandoff}=SqliteGammaStore.prototype;
  let calls=0;
  t.mock.method(SqliteGammaStore.prototype,"checkHandoff",function(cmd,...args) {
    const ok=checkHandoff.call(this,cmd,...args);
    if (++calls===4) cmd.payload.destination="elsewhere";
    return ok;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/handoff/);
  assert.deepEqual(retryContrastLines(report,x.digest),[]);
});

test("a corrupted durable retry is not reported as an application difference",async t=>{
  const x=await fixture(t,pager);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args) {
    const r=dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET payload_json='{}' WHERE status='Pending'");
    return r;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/request/);
  assert.deepEqual(retryContrastLines(report,x.digest),[]);
});

test("the same state tag cannot hide a changed saved field at handoff",async t=>{
  const x=await fixture(t,pager);
  const {checkHandoff}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"checkHandoff",function(cmd,...args) {
    const ok=checkHandoff.call(this,cmd,...args);
    if (cmd.attemptId===2) this.db.exec("UPDATE envelopes SET state_json=json_set(state_json,'$.value.primary','edited')");
    return ok;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/saved state/);
  assert.deepEqual(retryContrastLines(report,x.digest),[]);
});

test("the ordinary review explains which request depends on the changed field",async t=>{
  const {file}=await fixture(t,pager), out=file+".report";
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  const {retryContrast:report,currentInduction:{digest}}=r.evidence;
  const [line]=retryContrastLines(report,digest), {line:short}=shortRetry(report,digest);
  const decisions=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert(full.includes(line));
  assert(decisions().includes(line));
  assert(brief(r).includes(short),brief(r));
  report.rows[0].control.retry.atMs++;
  assert(!decisions().includes(line));
  assert(!brief(r).includes(short));
});

test("the explanation discloses an earlier request that also changed",async t=>{
  const source=pager.replace("send page",`send readonly ready(id: String, timeout: Duration) -> Yes | TimedOut
  send page`).replace("Posting(Route)","Checking Posting(Route)").replace("init() => {",`init() => {
    send Relay.ready(address.primary, timeout: 2ms)
    enter Checking
  }
  state Checking {
    on Relay.ready::TimedOut => enter Done
    on Relay.ready::Yes => {`).replace("  state Posting","  }\n  state Posting");
  const {rows,lines}=await fixture(t,source);
  const [{run,control,earlier}]=rows;
  assert.equal(earlier,true);
  assert.notDeepEqual(run.calls[0],control.calls[0]);
  assert.deepEqual(run.inputs.slice(1),control.inputs.slice(1));
  assert.match(lines[0],/earlier request also changed.*simulated replies stayed fixed/);
});

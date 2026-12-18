import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import test from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {requestEchoes} from "../../compiler/bin/model/request-echoes.mjs";
import {replyInfluence,checkedInfluence} from "../../compiler/bin/model/reply-influence.mjs";
import {influenceExamples} from "../../compiler/bin/model/reply-influence-run.mjs";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {fixture,gamma} from "./choice-cases.mjs";

const read=f=>readFileSync(resolve(import.meta.dirname,"../auto-holdout",f+".gamma"),"utf8");
const print=read("dispatch/dispatch");
const pickup=read("field/pickup/app");
const supply=read("supply/app");

async function analyze(t,program,selected=false) {
  const {file,dir}=fixture(t,program);
  const {digest,bindings}=await compile(gamma,file);
  const echoes=selected?await requestEchoes(gamma,file,digest,dir):undefined;
  if (selected) assert.equal(echoes?.status,"analyzed");
  const report=await replyInfluence(gamma,file,digest,dir,echoes);
  assert.equal(report?.status,"analyzed",report?.error);
  const proof=join(dir,report.proof.file);
  const replay=execFileSync("z3",[proof],{encoding:"utf8",timeout:15000});
  assert.deepEqual(replay.trim().split(/\s+/),report.proof.expected);
  const copy=JSON.parse(JSON.stringify(report));
  assert.deepEqual(checkedInfluence(copy,digest,dir),report.rows);
  assert.deepEqual(checkedInfluence(copy,"other",dir),[]);
  copy.rows[0].event="Other.read::Found";
  assert.deepEqual(checkedInfluence(copy,digest,dir),[]);
  const run=()=>influenceExamples(gamma,file,report,dir);
  const bytes=readFileSync(proof);
  writeFileSync(proof,"(check-sat)");
  assert.deepEqual(checkedInfluence(report,digest,dir),[]);
  writeFileSync(proof,bytes);
  const row=(field,to,event)=>{
    const rows=report.rows.filter(r=>r.field===field && r.to===to && (!event || r.event===event));
    assert.equal(rows.length,1);
    return rows[0].claims;
  };
  return {rows:report.rows,row,bindings,run};
}

test("a guard can change selection while preventing a different booked quantity",async t=>{
  for (const changed of [false,true]) {
    const source=changed?print.replace("q.run == round.run","q.run.artwork == round.run.artwork"):print;
    const {rows,run}=await analyze(t,source,true);
    const pairs=(await run()).results;
    for (const lane of ["hill","pier"]) {
      const event="Press.quote."+lane+"::Offered";
      const [early,late]=rows.filter(r=>r.field==="run.copies" && r.event===event).map(r=>r.claims);
      for (const k of ["store","viewNow","viewLater","Press.book presence","Press.book body"])
        assert.equal(late[k],"excluded");
      assert.equal(early.viewNow,"excluded");
      assert.equal(early.viewLater,changed?"excluded":"open");
      assert.equal(early["Press.book presence"],changed?"excluded":"open");
      assert.equal(early["Press.book field sent.quote.run.copies"],changed?"open":"excluded");
      const [x]=pairs.filter(r=>r.event===event && r.field==="run.copies");
      assert.deepEqual(x.next,{atMs:10000,event:{timerId:1,kind:"Select",payload:{at:10000}}});
      const [a,b]=x.writes;
      assert.equal(a.payload.quote.run.copies,x.init.init.run.copies);
      if (changed) {
        assert.equal(x.output,"quote.run.copies");
        assert.equal(b.payload.quote.run.copies,x.changed);
        assert.notEqual(x.changed,x.init.init.run.copies);
        assert.deepEqual(x.views[0],x.views[1]);
      } else {
        assert.equal(b,null);
        assert.equal(x.views[1].v1,"Unavailable");
      }
    }
  }
});

test("the other press's real name can enable a write that the matching reply did not",async t=>{
  const {run}=await analyze(t,print.replace("hill: Some(q)","pier: Some(q)"),true);
  const {results}=await run();
  const hit=results.find(x=>x.event==="Press.quote.hill::Offered" && x.field==="press");
  const fixed=results.filter(x=>x.fixed);
  assert.equal(fixed.length,2);
  for (const r of fixed) {
    assert.equal(r.fixed,"press");
    assert.notEqual(r.field,"press");
    assert.equal(r.read.event.payload.press,"Pier");
    assert.equal(r.read.event.kind,"Press.quote.hill::Offered");
  }
  assert.deepEqual([hit.read.event.payload.press,hit.changed],["Hill","Pier"]);
  assert.equal(hit.writes[0],null);
  assert.equal(hit.writes[1].payload.quote.press,"Pier");
  assert.deepEqual(hit.views,[{v1:"Unavailable"},{v1:"Booking Pier"}]);
});

test("a competing read supplies the second eligible offer before the changed reply",async t=>{
  const source=print.replace("None => hill","None => None").replace("None => pier","None => None");
  const {run}=await analyze(t,source,true);
  const {results}=await run();
  assert.equal(results.length,6);
  for (const {read,prior,writes,fixed} of results) {
    assert.equal(fixed,undefined);
    assert.equal(prior.length,1);
    assert.notEqual(prior[0].event.attemptId,read.event.attemptId);
    assert.notEqual(prior[0].event.kind,read.event.kind);
    assert.equal(writes[0].kind,"Press.book");
    assert.equal(writes[1],null);
  }
});

test("a station mismatch reaches the real locker on the same caller scan",async t=>{
  const good=await analyze(t,pickup);
  assert.equal(good.row("station","Offered").pair,"excluded");
  const {row,run}=await analyze(t,pickup.replace("slot.station == station && ",""));
  const c=row("station","Offered");
  assert.equal(c.viewNow,"excluded");
  assert.equal(c.viewLater,"open");
  assert.equal(c["Locker.release presence"],"excluded");
  assert.equal(c["Locker.release field sent.slot.bay"],"excluded");
  assert.equal(c["Locker.release only sent.slot.station"],"open");
  const {results:[x],stats}=await run();
  assert.equal(stats.replays,4);
  assert.deepEqual(x.shared.input.event.payload.slot,x.writes[0].payload.slot);
  assert.deepEqual(x.shared.views.map(v=>v.v1.label),["Opened","Ask staff"]);
  assert.equal(x.next.event.kind,"Scan");
  assert.equal(x.output,"slot.station");
  assert.deepEqual(x.writes.map(c=>c.payload.slot.station),[x.init.init.station,x.changed]);
  assert.deepEqual(x.views[0],x.views[1]);
  const proto=SqliteGammaStore.prototype,original=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args){
    const result=original.apply(this,args);
    if (args[2].kind==="Scan") {
      const q=this.db.prepare("SELECT payload_json FROM outbox WHERE kind='Locker.release'").get();
      const body=JSON.parse(q.payload_json);
      body.slot.station+="!";
      changed+=this.db.prepare("UPDATE outbox SET payload_json=? WHERE kind='Locker.release'").run(JSON.stringify(body)).changes;
    }
    return result;
  });
  await assert.rejects(run(),/queue differs/);
  assert.equal(changed,1);
});

test("a depot that drops out of the calculation cannot affect future moves or reads",async t=>{
  const {row}=await analyze(t,supply.replace("stock.depot != order.origin","stock.depot == order.destination"));
  const c=row("depot","Measuring");
  assert.equal(c.store,"open");
  assert.equal(c["Pool.move both"],"open");
  for (const k of ["split","viewNow","viewLater","Pool.move presence","Pool.move body","Pool.move metadata"])
    assert.equal(c[k],"excluded",k);
});

const transfer=`module Archive
version 1
type Label { code: String }
external Desk {
  send readonly find(code: String, timeout: Duration) -> Found(Label) | TimedOut
  send file(code: String, timeout: Duration) -> Filed | TimedOut | UncertainCrash
}
event { Shift Publish }
states v1 {
  Finding
  Ready { current: String, previous: String }
  Sending
  terminal Done
}
machine Archive(code: String) uses Desk {
  init() => {
    send Desk.find(code, timeout: 5s)
    enter Finding
  }
  state Finding {
    ignore Shift
    ignore Publish
    on Desk.find::TimedOut => enter Done
    on Desk.find::Found(x) => enter Ready { current: x.code, previous: code }
  }
  state Ready(r) {
    on Shift => stay Ready { current: code, previous: r.current }
    on Publish => {
      send Desk.file(r.previous, timeout: 5s)
      enter Sending
    }
  }
  state Sending {
    ignore Shift
    ignore Publish
    on Desk.file::{Filed | TimedOut | UncertainCrash} => enter Done
  }
}
view v1 -> String {
  Ready(r) => "Ready"
  Finding | Sending | Done => "Other"
}`;

async function take(bindings,changed,n) {
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"run",nowMs:()=>0});
  const issued=[];
  const runner=createRunner(bindings.archiveMachine,store,{execEmit:assert.fail,async execSend(c){
    if(c.kind==="Desk.find") return {tag:"Found",value:{code:changed?"right":"left"}};
    issued.push(c.payload.code);
    return {tag:"Filed"};
  }});
  try {
    runner.create("one",{code:"left"});
    await runner.pump("one");
    for(let i=0;i<n;i++)runner.dispatch("one",{kind:"Shift"});
    const view=bindings.archiveViews.v1(runner.getState("one").state);
    runner.dispatch("one",{kind:"Publish"});
    await runner.pump("one");
    return [view,issued];
  } finally {store.close();}
}

test("a stay can copy a hidden field into a later write before another stay erases it",async t=>{
  for(const [effect,source] of [
    ["delayed",transfer],
    ["erased",transfer.replace("previous: r.current","previous: code")],
    ["shown",transfer.replace('=> "Ready"','=> "Ready " + r.previous')],
  ]) {
    const {bindings,row,run}=await analyze(t,source);
    const claims=row("code","Ready");
    assert.equal(claims["Desk.file body"],effect==="erased"?"excluded":"open");
    assert.equal(claims.viewLater,effect==="shown"?"open":"excluded");
    assert.equal(claims.viewNow,"excluded");
    assert.equal((await run()).results.length,0);
    for(const n of [0,1,2,20]) {
      const hidden=await take(bindings,true,n),base=await take(bindings,false,n);
      const show=n===1 && effect!=="erased";
      assert.deepEqual(hidden[1],show?["right"]:["left"]);
      assert.equal(hidden[0]!==base[0],show && effect==="shown");
    }
  }
});

test("unsupported multi-write exits return no property",async t=>{
  const line="send Desk.file(r.previous, timeout: 5s)";
  const {file}=fixture(t,transfer.replace(line,line+"\n      "+line));
  const r=await replyInfluence(gamma,file);
  assert.equal(r.status,"unverified");
  assert.match(r.error,/multiple writes/);
  assert.deepEqual(checkedInfluence(r,r.digest),[]);
});


test("changed metadata counts even with an identical request body",async t=>{
  const source=transfer.replace("type Label { code: String }","type Label { code: Instant }")
    .replaceAll("code: String","code: Instant").replaceAll(": String, previous: String",": Instant, previous: Instant")
    .replace("send file(code: Instant, timeout: Duration)","send file(code: Instant, timeout: Duration, safe_until: Instant)")
    .replaceAll("Filed | TimedOut","Filed | Expired | TimedOut")
    .replace("Desk.file(r.previous, timeout: 5s)","Desk.file(code, timeout: 5s, safe_until: r.current)");
  const {row}=await analyze(t,source);
  const c=row("code","Ready");
  assert.equal(c["Desk.file metadata"],"open");
  assert.equal(c["Desk.file body"],"excluded");
  assert.equal(c["Desk.file presence"],"excluded");
});

test("two readings of a Boolean cannot differ inside either arm of its own test",async t=>{
  const source=transfer.replace("type Label { code: String }","type Label { code: Bool }")
    .replace("=> enter Ready { current: x.code, previous: code }",
      "=> { if x.code { enter Ready { current: code, previous: code } } else { enter Done } }");
  const {rows}=await analyze(t,source);
  assert.equal(rows.length,2);
  assert.ok(rows.every(r=>r.claims.pair==="excluded"));
});

test("a split can leave a later write possible on just one side",async t=>{
  const fork=transfer.replace("  Sending\n  terminal","  Blue\n  Green\n  Sending\n  terminal")
    .replace(/on Shift => stay Ready[\s\S]*?state Sending/, `on Shift => {
      if r.current == code { enter Blue } else { enter Green }
    }
    on Publish => enter Done
  }
  state Blue {
    ignore Shift
    on Publish => {
      send Desk.file("one", timeout: 5s)
      enter Sending
    }
  }
  state Green {
    ignore Shift
    on Publish => {
      send Desk.file("two", timeout: 5s)
      enter Sending
    }
  }
  state Sending`).replace("Finding | Sending | Done","Finding | Blue | Green | Sending | Done");
  for (const both of [true,false]) {
    const source=both?fork:fork.replace('send Desk.file("two", timeout: 5s)\n      enter Sending',"enter Done");
    const {row,bindings}=await analyze(t,source);
    const c=row("code","Ready");
    assert.equal(c.split,"open");
    assert.equal(c["Desk.file presence"],"open");
    assert.equal(c["Desk.file both"],both?"open":"excluded");
    assert.equal(c["Desk.file body"],both?"open":"excluded");
    assert.deepEqual((await take(bindings,false,1))[1],["one"]);
    assert.deepEqual((await take(bindings,true,1))[1],both?["two"]:[]);
  }
});

test("a service guard can reject a proposed contrast before any witness exists",async t=>{
  const guarded=pickup.replace("slot.station == station && ","")+
    "\ncontract { enforce own on Directory.locate::Assigned(id, place, slot) => slot.station == place }\n";
  const {row,run}=await analyze(t,guarded);
  assert.equal(row("station","Offered")["Locker.release body"],"open");
  const {results,stats}=await run();
  assert.ok(stats.models>0);
  assert.equal(results.length,0);
});

// Exhaust the truth tables independently of the emitted code and Z3.
// Only the read reply changes in a pair. A shared context bit can hide
// the difference on one row of the table while exposing it on the other.
test("all 16 two-input functions agree with independent write observations",async t=>{
  let independent=0, runs=0;
  for (let mask=0;mask<16;mask++) {
    const expected=(answer,mode)=>Boolean(mask & (1<<(2*Number(answer)+Number(mode))));
    const yes=m=>expected(true,m),no=m=>expected(false,m);
    const expression=`if r.current { if mode { ${yes(true)} } else { ${yes(false)} } } else { if mode { ${no(true)} } else { ${no(false)} } }`;
    const source=transfer.replaceAll("code: String","code: Bool")
      .replace("current: String, previous: String","current: Bool, previous: Bool")
      .replace("machine Archive(code: Bool)","machine Archive(code: Bool, mode: Bool)")
      .replace("Desk.file(r.previous,","Desk.file("+expression+",");
    const {bindings,row}=await analyze(t,source);
    const claims=row("code","Ready");
    const constant=[false,true].every(m=>yes(m)===no(m));
    assert.equal(claims["Desk.file body"],constant?"excluded":"open","mask "+mask);
    assert.equal(claims["Desk.file presence"],"excluded");
    assert.equal(claims.viewLater,"excluded");
    independent+=Number(constant);
    for (const mode of [false,true]) for (const answer of [false,true]) {
      const store=new SqliteGammaStore({dbPath:":memory:",bootId:"run",nowMs:()=>0});
      try {
        const writes=[];
        const runner=createRunner(bindings.archiveMachine,store,{execEmit:assert.fail,execSend(command){
          if (command.kind==="Desk.find") return {tag:"Found",value:{code:answer}};
          assert.equal(command.kind,"Desk.file");
          writes.push(command.payload.code);
          return {tag:"Filed"};
        }});
        runner.create("a",{code:false,mode});
        await runner.pump("a");
        runner.dispatch("a",{kind:"Publish"});
        await runner.pump("a");
        assert.deepEqual(writes,[expected(answer,mode)]);
        runs++;
      } finally {store.close();}
    }
  }
  assert.deepEqual([independent,runs],[4,64]);
});

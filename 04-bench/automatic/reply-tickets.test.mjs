// A ceramic studio chooses whether to fire a tray. The later slip can
// name a different tray or report a different decision. No earlier
// release or owner requirement is used to choose either experiment.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore,sameValue} from "../../runtime/src/index.ts";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {ticketExamples} from "../../compiler/bin/model/reply-local-reads.mjs";
import {localDeliveries} from "../../compiler/bin/model/reply-local-run.mjs";
import {exchanged,ticketLines} from "../../compiler/bin/model/reply-tickets.mjs";
import {invoke,stripped} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const protocol=`module Studio
version 1
type Tray { claim: String, clay: String, cone: Int }
type Firing { specimen: Tray, fired: Bool, note: String, stamp: String }
external Workshop { call fire(tray: Tray) -> Closed(Firing) }`;
const potter=`module Potter
version 1
use "./protocol.gamma"
external Shelf {
  send readonly pick(label: String, timeout: Duration) -> Found(String) | Empty | TimedOut
}
type ResultCode = Unavailable | Glazed(String) | Held(String)
task Potter(claim: String, label: String, cone: Int) -> ResultCode key claim uses Shelf, Workshop {
  let selected: String = await Shelf.pick(label, timeout: 3s) as Ordering {
    Found(code) => resume code
    Empty => return Unavailable
    TimedOut => retry
  }
  let check: Firing = await Workshop.fire(Tray { claim: claim, clay: selected, cone: cone }) as Waiting {
    Closed(record) => resume record
  }
  return if check.fired { Glazed(check.stamp) } else { Held(check.stamp) }
}
type Display { report: String, mark: Option<String> }
view v1 -> Display {
  Ordering | Waiting => Display { report: "Queued", mark: None }
  Returned(result) => match result {
    Unavailable => Display { report: "Out of stock", mark: None }
    Glazed(mark) => Display { report: "Glazed", mark: Some(mark) }
    Held(mark) => Display { report: "Held", mark: Some(mark) }
  }
}`;
const kiln=`module Kiln
version 1
use "./protocol.gamma"
external Oven {
  send readonly test(piece: Tray, timeout: Duration) -> Limit(Int) | TimedOut
  send schedule(piece: Tray, allowed: Bool, timeout: Duration) -> Set | TimedOut | UncertainCrash
  send readonly check(piece: Tray, timeout: Duration) -> Slip(Firing) | TimedOut
}
states v1 {
  Measuring { tray: Tray, next: Option<Tray> }
  Heating { tray: Tray, next: Option<Tray> }
  Waiting { tray: Tray, next: Option<Tray> }
  terminal Done
}
machine Kiln(batch: String) uses Workshop, Oven {
  init(head: Tray, tail: Option<Tray>) => {
    send Oven.test(head, timeout: 3s)
    enter Measuring { tray: head, next: tail }
  }
  state Measuring(s) {
    on Oven.test::Limit(max) => {
      send Oven.schedule(s.tray, s.tray.cone <= max, timeout: 3s)
      enter Heating { tray: s.tray, next: s.next }
    }
    on Oven.test::TimedOut => {
      send Oven.test(s.tray, timeout: 3s)
      stay Measuring(s)
    }
  }
  state Heating(s) {
    on Oven.schedule::{Set | TimedOut | UncertainCrash} => {
      send Oven.check(s.tray, timeout: 3s)
      enter Waiting { tray: s.tray, next: s.next }
    }
  }
  state Waiting(s) {
    on Oven.check::Slip(note) => {
      reply Workshop.fire(s.tray, note)
      match s.next {
        Some(piece) => {
          send Oven.test(piece, timeout: 3s)
          enter Measuring { tray: piece, next: None }
        }
        None => enter Done
      }
    }
    on Oven.check::TimedOut => {
      send Oven.check(s.tray, timeout: 3s)
      stay Waiting(s)
    }
  }
}`;

function linked(t,{caller=potter,writer=kiln,types=protocol}={}) {
  const {dir,file}=fixture(t,caller), peer=join(dir,"writer.gamma");
  writeFileSync(join(dir,"protocol.gamma"),types);
  writeFileSync(peer,writer);
  return {dir,file,peer};
}

test("a real second ticket supplies a complete substitute and both outcomes preserve the earlier write",async t=>{
  const {file,dir}=linked(t);
  const cli=invoke(dir,gamma,["review",file,"--out","audit"]);
  assert.equal(cli.status,0,cli.stderr+cli.stdout.slice(0,500));
  const review=JSON.parse(readFileSync(join(dir,"audit/report.json"),"utf8"));
  const {replyLocalReads:r,currentInduction:f}=review.evidence;
  const lines=ticketExamples(r,f.digest);
  assert.equal(lines.length,3);
  for (const line of lines) {
    assert.ok(cli.stdout.includes(line),line);
    assert.ok(brief(review).includes(line),line);
  }
  assert.match(lines[0],/Oven.check returned ticket 2’s specimen.*1 still got Glazed/);
  assert.match(lines[1],/Oven.schedule.allowed=true.*Oven.check.fired.*Glazed.*Held/);
  assert.match(lines[2],/Shelf.pick.*label-1.*answer-0-1.*Workshop.fire.clay/);
  const cases=r.rows[0].examples,[one,two]=cases;
  const swapped=cases.find(e=>e.change?.kind==="other-ticket");
  assert.deepEqual(one.subject,one.writer.claim.payload.piece);
  assert.notDeepEqual(one.subject,two.subject);
  assert.deepEqual(swapped.history.at(-1).answer.specimen,two.subject);
  assert.deepEqual(swapped.subject,one.subject);
  assert.deepEqual(swapped.answeredAfter,[true,false]);
  assert.deepEqual(swapped.state,one.state);
  assert.deepEqual(swapped.views,one.views);
  assert.deepEqual(ticketExamples(r,"older"),[]);
  for (const change of [e=>e.history[0].issued[0].payload.label="elsewhere",
    e=>e.writer.claim.claimGen++,e=>e.history.at(-1).answer.stamp="other",
    e=>e.input.event.payload.specimen.cone++,e=>e.answeredAfter[1]=true,
    e=>e.views.v1.report="Held",e=>e.state.value.tag="Held"]) {
    const altered=structuredClone(swapped);
    change(altered);
    assert.equal(exchanged(one,altered,two,swapped.change.swap),false);
  }
  swapped.subject.cone++;
  assert.deepEqual(ticketExamples(r,f.digest),[]);
});

test("a changed Boolean alone can reverse publication with every other answer field fixed",async t=>{
  const read=n=>stripped("04-bench/exp5-publish/"+n+".gamma");
  const {file,peer}=linked(t,{caller:read("publish"),writer:read("indexer"),types:read("protocol")});
  const {digest}=await compile(gamma,file);
  const run=await localDeliveries(gamma,file,digest,peer);
  assert.equal(run.status,"sampled",run.error);
  const lines=ticketLines(run.examples);
  assert.match(lines[0],/Repository.find returned ticket 2’s change/);
  assert.match(lines[1],/Repository.apply.accept=false.*Repository.find.accepted.*Published.*Conflict/);
  assert.match(lines[2],/Objects.inspect.*blob-1.*answer-0-1.*Catalog.publish.blob/);
  const a=run.examples[0],b=run.examples.find(e=>e.change?.kind==="reply");
  const x=a.input.event.payload,y=b.input.event.payload;
  assert.deepEqual(x.change,a.subject);
  assert.deepEqual({...x,accepted:!x.accepted},y);
  assert.deepEqual(a.views.v1.revision,b.views.v1.revision);
  assert.equal(x.change.base===x.previous,false);
  assert.equal(x.revision!==x.previous,true);
  assert.equal(x.accepted,true);
  assert.equal(y.accepted,false);
  // Every other fact stayed fixed. Neither equality can determine
  // the choice for these admitted histories.
  assert.deepEqual(a.history.slice(0,-2),b.history.slice(0,-2));
});

test("a guard at either boundary blocks the substitution, a tautology does not",async t=>{
  const caller="\ncontract { enforce owns on Workshop.fire::Closed(job, note) => note.specimen == job }\n";
  const worker="\ncontract { enforce owns on Oven.check::Slip(piece, note) => note.specimen == piece }\n";
  for (const [a,b,shown] of [[caller,"",false],["",worker,false],["",worker.replace("== piece","== note.specimen"),true]]) {
    const {file,peer}=linked(t,{caller:potter+a,writer:kiln+b});
    const {digest}=await compile(gamma,file);
    const run=await localDeliveries(gamma,file,digest,peer);
    assert.equal(run.status,"sampled",run.error);
    assert.ok(run.examples.length>=2);
    assert.equal(run.examples.some(e=>e.change?.kind==="other-ticket"),shown);
  }
});

test("independent inputs and a host verifier can reject the same slip before either ticket advances",async t=>{
  const {file,peer}=linked(t);
  const {bindings:{potterMachine:caller,potterViews:views}}=await compile(gamma,file);
  const {bindings:{kilnMachine:writer}}=await compile(gamma,peer);
  const trays=[{claim:"cup",clay:"porcelain",cone:10},{claim:"vase",clay:"stoneware",cone:6}];
  for (const [strict,slot] of [[false,1],[true,1],[true,0]]) {
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>0});
    try {
      const slip={specimen:trays[slot],fired:true,note:"done",stamp:"batch-7"};
      const link=store.linkWriter(caller,writer,(tray,note)=>sameValue(note,slip) &&
        (!strict || sameValue(note.specimen,tray)));
      const service={execSend({kind,payload}) {
        if (kind==="Shelf.pick") return {tag:"Found",value:payload.label};
        assert.deepEqual(payload.piece,trays[0]);
        if (kind==="Oven.test") return {tag:"Limit",value:12};
        if (kind==="Oven.schedule") {assert.equal(payload.allowed,true);return {tag:"Set"};}
        assert.equal(kind,"Oven.check");
        return {tag:"Slip",value:slip};
      },execEmit:assert.fail};
      const desk=createRunner(caller,store,service),oven=createRunner(writer,store,service);
      for (const {claim,clay,cone} of trays) {
        desk.create(claim,{claim,label:clay,cone});
        await desk.pump(claim);
      }
      const batch=link.flush();
      await oven.pump(batch);
      await oven.pump(batch);
      const answered=()=>store.db.prepare("SELECT answer_json IS NOT NULL AS done FROM local_calls ORDER BY seq")
        .all().map(r=>r.done);
      if (strict && slot===1) {
        const prior=store.getState(batch);
        await assert.rejects(oven.pump(batch),/Unconfirmed local evidence/);
        assert.deepEqual(store.getState(batch),prior);
        assert.deepEqual(answered(),[0,0]);
      } else {
        await oven.pump(batch);
        assert.equal(views.v1(store.getState("cup").state).report,"Glazed");
        assert.deepEqual(answered(),[1,0]);
      }
      assert.equal(store.getState("vase").state.tag,"Waiting");
    } finally {store.close();}
  }
});

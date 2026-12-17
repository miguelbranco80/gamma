// Requires the event-transaction SQLite examples.
import assert from "node:assert/strict";
import {test} from "node:test";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=`module Desk
version 1
event { Frame { caption: String, submit: Bool } Open }
external Printer {
  send print(caption: String, timeout: Duration) -> Ready | TimedOut | UncertainCrash
}
states v1 { Closed Desk InFlight terminal Done terminal Stopped }
machine Gallery uses Printer {
  init() => enter Closed
  state Closed {
    defer Frame
    on Open => enter Desk
  }
  state Desk {
    ignore Open
    on Frame(f) => if f.submit {
      send Printer.print(f.caption, timeout: 1s)
      enter InFlight
    } else { stay Desk }
  }
  state InFlight after 3s => Cutoff {
    ignore Open
    on Frame(f) => enter Stopped
    on Cutoff => enter Stopped
    on Printer.print::{Ready | TimedOut | UncertainCrash} => enter Done
  }
}
view v1 -> String {
  Closed => "closed" Desk => "desk" InFlight => "sent"
  Done => "done" Stopped => "stopped"
}`;

test("match FIFO decisions in one dispatch and compare the read only at commit",async t=>{
  const {file,dir}=fixture(t,source);
  const events=await eventRules(gamma,file,inductionPlan(gamma,file).digest);
  assert.equal(events.rows[0].status,"proved",events.rows[0].reason);
  const x=events.rows[0].replays.find(e=>e.request);
  assert.equal(x.request.status,"Cancelled");
  function verify(file,out) {
    const cli=invoke(dir,gamma,["verify",file,"--automatic","--out",out]);
    assert.equal(cli.status,0,cli.stderr+cli.stdout);
    return join(dir,out);
  }
  const graph=verify(file,"original");
  const {bounds}=await crosscheck(gamma,file,graph);
  const probe=(graph,replay=2,records=events)=>crosscheck(gamma,file,graph,{...bounds,limit:1,replay},
    undefined,undefined,undefined,undefined,undefined,records);
  const r=await probe(graph);
  assert.equal(r.status,"sampled",r.error??JSON.stringify(r.disagreement));
  assert.deepEqual(r.explored.eventPaths,{
    available:4,completed:4,attempts:14,skipped:0,decisions:18,additionalEndings:["Stopped"],
  });
  assert.equal(r.explored.publicAnswers.snapshots,15);
  assert.deepEqual(r.terminalCoverage,{reached:["Stopped"],modeledOnly:["Done"]});
  const capped=await probe(graph,1);
  assert.deepEqual(capped.explored.eventPaths,{
    available:4,completed:2,attempts:6,skipped:2,decisions:6,additionalEndings:[],
  });
  const wrong=structuredClone(events);
  wrong.rows[0].replays[0].batch.order.reverse();
  assert.equal((await probe(graph,2,wrong)).status,"unverified");

  // A change on the second replay must be reproduced at Open. No Frame
  // was dispatched between Open and the commit for Stopped.
  const other=join(dir,"other.gamma");
  writeFileSync(other,source.replace("on Frame(f) => enter Stopped","on Frame(f) => enter Done"));
  const m=await probe(verify(other,"bad"));
  assert.equal(m.status,"disagreement",m.error);
  assert.equal(m.disagreement.replayed,true);
  assert.deepEqual(m.disagreement.trace,x.inputs);
  assert.equal(m.disagreement.taken.event,"Frame");
  assert.equal(m.disagreement.taken.replay,true);
  assert.equal(m.disagreement.taken.state,"Stopped");
  const {bindings}=await compile(gamma,file);
  const trace=[],calls=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"fifo",nowMs:()=>0,onTrace:x=>trace.push(x)});
  try {
    const runner=createRunner(bindings.galleryMachine,db,{execSend:c=>calls.push(c)});
    const [start,...rest]=m.disagreement.trace;
    runner.create("x",start.init);
    for (const x of rest) runner.dispatch("x",x.event);
    assert.deepEqual(trace.slice(-3).map(s=>[s.phase,s.eventKind,s.stateTag]),
      [["Step","Open","Desk"],["Replay","Frame","InFlight"],["Replay","Frame","Stopped"]]);
    assert.equal(runner.getState("x").state.tag,"Stopped");
    await runner.pump("x");
    assert.deepEqual(calls,[]);
    assert.equal(db.db.prepare("SELECT status FROM outbox").get().status,"Cancelled");
    assert.equal(db.db.prepare("SELECT status FROM timers").get().status,"Cancelled");
  } finally { db.close(); }
});

import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {checkedEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma,prove,radioProgram} from "./choice-cases.mjs";

function audit(dir,row) {
  const path=join(dir,row.proof.file);
  assert.equal(hash(readFileSync(path,"utf8")),row.proof.digest);
  const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(answers,[...row.claim.cells.map(()=>"sat"),"unsat"]);
  assert.deepEqual(answers,row.proof.expected);
}

async function inspect(t,source,event) {
  const {dir,file}=fixture(t,source), {digest}=inductionPlan(gamma,file);
  const result=JSON.parse(JSON.stringify(await eventRules(gamma,file,digest,dir)));
  const row=checkedRules(result,digest).find(r=>r.event===event);
  if (row) audit(dir,row);
  return {row,result,digest,file};
}

test("each Mix exit has its own fresh history in the decision view and the executable graph",async t=>{
  const {dir,file}=fixture(t,radioProgram()), out=join(dir,"review");
  const text=execFileSync(gamma,["review",file,"--decisions","--out",out],{encoding:"utf8",timeout:120000});
  assert.doesNotMatch(text,/Mix → rule incomplete/);
  assert.match(text,/saved\.short_wave\.value\.peak_db > saved\.fm\.value\.peak_db/);
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const {digest}=e.currentInduction, folder=join(out,"current");
  prove(e.choices,folder,["sat","sat","sat","sat","sat","unsat"]);
  const [row]=checkedRules(e.eventRules,digest);
  audit(folder,row);
  assert.equal(checkedEvents(e,digest).totals.complete,3);
  assert.equal(e.currentExecutions.explored.eventPaths.completed,5);
  assert.equal(row.targets,5);
  assert.deepEqual(row.examples.map(x=>x.index).sort(),[0,1,2,3,4]);
  const {primary,saved}=e.eventRules.explored;
  assert.ok(primary.paths>0 && primary.paths<=e.eventRules.limits.paths);
  assert.ok(primary.assignments>=5 && primary.assignments<=e.eventRules.limits.assignments);
  assert.deepEqual(saved,{paths:0,assignments:0});

  const {bindings:{radioMachine}}=await compile(gamma,file);
  for (const {index,prior,inputs,state} of row.examples) {
    const dbPath=join(dir,index+".sqlite");
    let now=0;
    const open=bootId=>new SqliteGammaStore({dbPath,bootId,nowMs:()=>now});
    const db=open("first");
    try {
      const runner=createRunner(radioMachine,db,{execSend:assert.fail,execEmit:assert.fail});
      for (const step of inputs) {
        now=step.atMs;
        if (step===inputs.at(-1)) assert.deepEqual(runner.getState("unit").state,prior);
        if (step.init) runner.create("unit",step.init);
        else runner.dispatch("unit",step.event);
      }
    } finally { db.close(); }
    const reopened=open("again");
    try {
      const env=reopened.db.prepare("SELECT * FROM envelopes WHERE id='unit'").get();
      assert.equal(env.is_terminal,1);
      assert.equal(env.ver,inputs.length);
      assert.deepEqual(JSON.parse(env.state_json),state);
      assert.deepEqual(reopened.db.prepare("SELECT event_id FROM consumed_events ORDER BY rowid").all()
        .map(r=>r.event_id),inputs.slice(1).map(x=>x.event.eventId));
    } finally { reopened.close(); }
    const reading=kind=>inputs.find(x=>x.event?.kind===kind)?.event.payload.sample;
    const a=reading("CaptureA"), b=reading("CaptureB");
    if (a && b) assert.notDeepEqual(a,b);
    const first=a && (!b || a.peakDb>b.peakDb || a.peakDb===b.peakDb && a.lag<b.lag);
    assert.equal(index,a ? b ? first ? 3 : 4 : 2 : b ? 1 : 0);
    assert.deepEqual(state,a || b ? {tag:"Played",value:first?a:b} : {tag:"Silence"});
  }
  for (const edit of [r=>r.examples.pop(), r=>r.examples.at(-1).inputs.pop(),
      r=>r.examples.find(x=>x.index===4).prior.value.fm.value.lag++, r=>delete r.proof]) {
    const copy=structuredClone(e);
    edit(copy.eventRules.rows[0]);
    assert.deepEqual(checkedRules(copy.eventRules,digest),[]);
    assert.equal(checkedEvents(copy,digest),undefined);
  }
});

test("the actual exit can require exact equality, a rare literal or an unusually large input",async t=>{
  const equal=radioProgram("a.peak_db == b.peak_db && a.lag == b.lag && a.band == b.band");
  const rare=radioProgram('a.peak_db == 91234567 && b.band == "⚡"');
  for (const source of [equal,rare]) {
    const {row}=await inspect(t,source,"Mix");
    assert.equal(row.complete,true);
    const sample=row.examples.find(x=>x.index===3);
    const {shortWave:a,fm:b}=sample.prior.value;
    if (source===equal) assert.deepEqual(a.value,b.value);
    else assert.deepEqual([a.value.peakDb,b.value.band],[91234567,"⚡"]);
    assert.deepEqual(sample.state,{tag:"Played",value:a.value});
  }
});

test("five joint exits stay within the search limits even when the last requires a tie",async t=>{
  const source=radioProgram("a.peak_db > b.peak_db").replace("} else { enter Played(b) }",`} else {
              if a.peak_db < b.peak_db { enter Played(b) }
              else {
                if a.lag < b.lag { enter Played(a) }
                else {
                  if a.lag > b.lag { enter Played(b) }
                  else { enter Silence }
                }
              }
            }`);
  const {row,result}=await inspect(t,source,"Mix");
  assert.equal(row.complete,true);
  assert.ok(result.explored.saved.paths<=result.limits.paths);
  assert.deepEqual(row.examples.map(x=>x.index).sort(),[0,1,2,3,4,5,6,7]);
  for (const {prior,index,state} of row.examples.filter(x=>x.index>=3)) {
    const {shortWave:{value:a},fm:{value:b}}=prior.value;
    const expected=a.peakDb>b.peakDb ? 3 : a.peakDb<b.peakDb ? 4 : a.lag<b.lag ? 5 : a.lag>b.lag ? 6 : 7;
    assert.equal(index,expected);
    assert.deepEqual(state,index===7 ? {tag:"Silence"} : {tag:"Played",value:index%2?a:b});
  }
});

test("a later capture that clears its sibling leaves two proved exits without examples",async t=>{
  const source=radioProgram().replace("short_wave: Some(e.sample)","short_wave: Some(e.sample), fm: None")
    .replace("fm: Some(e.sample)","fm: Some(e.sample), short_wave: None");
  const {row,result}=await inspect(t,source,"Mix");
  assert.ok(result.explored.saved.paths>0 && result.explored.saved.paths<=result.limits.paths);
  assert.equal(row.complete,false);
  assert.deepEqual(row.examples.map(x=>x.index).sort(),[0,1,2]);
  assert.equal(row.targets,5);
  assert.equal(row.claim.excluded,undefined);
});

test("follow an earlier guard through three independent updates and omit unrelated stays",async t=>{
  const {row}=await inspect(t,`module Access
version 1
type Flags { master: Bool, guest: Bool, owner: Bool, seen: Int }
event { Check Boost Observe ShowMaster ShowGuest ShowOwner }
states v1 { Ready(Flags) terminal Confirmed terminal Denied }
machine Doors {
  init() => enter Ready(Flags { master: false, guest: false, owner: false, seen: 0 })
  state Ready(s) {
    on Observe => stay Ready(s with { seen: 2 })
    on Boost => stay Ready(s with { seen: 42 })
    on ShowMaster => stay Ready(s with { master: true })
    on ShowGuest => stay Ready(s with { guest: true })
    on ShowOwner => if s.guest { stay Ready(s with { owner: true }) } else { stay Ready(s) }
    on Check => if s.master && s.owner { enter Confirmed } else { enter Denied }
  }
}`,"Check");
  assert.equal(row.complete,true);
  const ok=row.examples.find(x=>x.state.tag==="Confirmed");
  assert.deepEqual(ok.prior.value,{master:true,guest:true,owner:true,seen:0});
  const steps=ok.inputs.slice(1,-1).map(x=>x.event.kind);
  assert.ok(steps.indexOf("ShowGuest")<steps.indexOf("ShowOwner"));
  assert.deepEqual(steps.sort(),["ShowGuest","ShowMaster","ShowOwner"]);
});

const both=readFileSync(join(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8")
  .replace("None => hill","None => None").replace("None => pier","None => None");

test("two actual replies precede the alarm and one booking is handed off in that pump",async t=>{
  const {row}=await inspect(t,both,"Select");
  assert.equal(row.complete,true);
  const x=row.examples.find(x=>x.request);
  const [start,...steps]=x.inputs, alarm=steps.pop();
  assert.deepEqual(alarm,{atMs:10000,event:{kind:"Select",timerId:1,payload:{at:10000}}});
  assert.deepEqual(steps.map(s=>s.event.attemptId).sort(),[1,2]);
  for (const {event} of steps) {
    const lane=event.attemptId===1?"pier":"hill";
    assert.equal(event.kind,"Press.quote."+lane+"::Offered");
    assert.equal(event.claimGen,1);
    assert.deepEqual(event.payload.run,start.init.run);
    assert.deepEqual(x.prior.value[lane],{tag:"Some",value:event.payload});
  }
  const {pier:{value:p},hill:{value:h}}=x.prior.value;
  const q=h.cents<p.cents || h.cents===p.cents && h.ready<p.ready ? h : p;
  assert.deepEqual(x.state,{tag:"Booking",value:q});
  assert.deepEqual(x.request,{kind:"Press.book",attemptId:3,claimGen:1,status:"Dispatched",readonly:false,
    timeoutMs:3000,safeUntilMs:Math.min(q.ready,q.expires),payload:{order:start.init.order,quote:q}});
  const missing=both.replace(/^ +send Press\.quote\.hill.*\n/gm,"");
  const partial=await inspect(t,missing,"Select");
  assert.equal(partial.row.complete,false);
  assert.ok(partial.result.explored.saved.assignments>0);
  assert.deepEqual(partial.row.examples.map(x=>x.state.tag),["NoOffer"]);
  const guarded=both+'\ncontract { enforce quote_guard on Press.book(id, q) => q.press == "North Pole" }\n';
  const blocked=await inspect(t,guarded,"Select");
  assert.equal(blocked.result.status,"analyzed");
  assert.equal(blocked.row,undefined);
  assert.match(blocked.result.rows[0].reason,/guards/);
});

test("corrupt only the new joint capture in SQLite",async t=>{
  const proto=SqliteGammaStore.prototype, original=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,e,...args) {
    const result=original.call(this,m,id,e,...args);
    if (e.kind==="Mix" && e.eventId==="rule-3")
      changed+=this.db.prepare("UPDATE envelopes SET state_json=json_set(state_json,'$.value.band','altered')").run().changes;
    return result;
  });
  const {result,row}=await inspect(t,radioProgram(),"Mix");
  assert.ok(changed);
  assert.equal(result.status,"disagreement");
  assert.equal(row,undefined);
});

test("a host mutation of the newly reached booking cannot supply evidence",async t=>{
  const proto=SqliteGammaStore.prototype, original=proto.claimPendingOutbox;
  let changed=false;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const group=original.apply(this,args);
    for (const c of group) if (c.kind==="Press.book") {
      changed=true;
      c.payload.quote.ticket+="!";
    }
    return group;
  });
  const {result,row}=await inspect(t,both,"Select");
  assert.ok(changed);
  assert.equal(result.status,"disagreement");
  assert.equal(row,undefined);
});

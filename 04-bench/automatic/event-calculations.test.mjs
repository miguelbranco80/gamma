import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ArithmeticError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {matchesRule} from "../../compiler/bin/model/decision-rule.mjs";
import {calculationLines} from "../../compiler/bin/model/event-calculation-text.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {valueText} from "../../compiler/bin/model/event-rule-text.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";
import {edits} from "../sprint/edits.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const air=readFileSync(join(import.meta.dirname,"../aircheck/desk.gamma"),"utf8");
const max=Number.MAX_SAFE_INTEGER;

async function trial(t,source) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true});
  const report=await eventRules(gamma,file,plan.digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedRules(JSON.parse(JSON.stringify(report)),plan.digest);
  const {machine}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"real",nowMs:()=>1});
  t.after(()=>db.close());
  function amend(row,change) {
    const cells=structuredClone(row.claim.cells);
    change(cells);
    const h=plan.handlers.find(h=>h.from===row.state && h.event===row.event);
    proveCases(plan,h,cells);
  }
  return {rows,db,machine,amend,report,plan,dir};
}

const adjustment=`module Meter version 1
event { Tick { open: Bool, adjustment: Option<Int>, units: Int } }
states v1 { Counting terminal Kept(Int) terminal Stopped }
machine Meter() {
  init() => enter Counting
  state Counting {
    on Tick(t) => if t.open { enter Kept(t.units / 3) } else { enter Stopped }
  }
}`;

test("a computed value uses integer division on both sides of zero",async t=>{
  const {rows:[row],db,machine}=await trial(t,adjustment);
  const [{value}]=row.claim.cells.find(c=>c.to==="Kept").values;
  assert.equal(valueText(value,"Int"),"trunc(input.units / 3)");
  for (const units of [-max,-5,-4,-3,-2,0,2,3,4,5,max]) {
    const input={units,open:true,adjustment:{tag:"None"}};
    const id="run"+units;
    db.createInstance(machine,id,{});
    db.dispatchEvent(machine,id,{kind:"Tick",payload:input,eventId:"tick"});
    const expected=Number(BigInt(units)/3n);
    assert.equal(valueAt(value,{input}),expected);
    assert.deepEqual(db.getState(id).state,{tag:"Kept",value:expected});
  }
});

test("equal integer results still need valid payloads and safe intermediates",async t=>{
  const {rows:[row],amend}=await trial(t,adjustment);
  const payload=["field","input.adjustment.#Some","number"];
  const present=["field","input.adjustment.#isSome","boolean"];
  const units=["field","input.units","number"];
  function add(expr) {
    return amend(row,cells=>{
      const [{value}]=cells.find(c=>c.to==="Kept").values;
      value.formula=["+",value.formula,expr];
    });
  }
  // Each of these additions is zero on mathematical integers.
  const missing=["-",payload,payload];
  const unsafe=["-",["-",["+",units,1],1],units];
  for (const extra of [missing,unsafe,["ite",present,0,missing]])
    assert.throws(()=>add(extra),/Incomplete or conflicting/);
  add(["ite",present,missing,0]);
  add(["ite",["<",units,max],unsafe,0]);
  assert.throws(()=>add(["/",units,0]),/decision formula/);
  assert.throws(()=>add(["+",present,1]),/decision formula/);
  assert.throws(()=>add(["+",["field","input.units","string"],1]),/decision formula/);
});

test("a possible overflow preserves the unknown assignment and the real rollback",async t=>{
  const {rows:[row],db,machine}=await trial(t,adjustment.replace("t.units / 3","(t.units + 1) - 1"));
  const keep=row.claim.cells.find(c=>c.to==="Kept");
  assert.deepEqual(keep.unknown,["saved"]);
  const tick=units=>db.dispatchEvent(machine,"one",{kind:"Tick",eventId:"tick",
    payload:{units,open:true,adjustment:{tag:"None"}}});
  db.createInstance(machine,"one",{});
  assert.throws(()=>tick(max),ArithmeticError);
  assert.equal(db.getState("one").state.tag,"Counting");
  tick(max-1);
  assert.equal(db.getState("one").state.value,max-1);
});

test("the first and second signatures save and queue the exact cut length",async t=>{
  for (const [source,delta] of [[air,0],[air.replaceAll("length: stop - start","length: stop - start + 1"),1]]) {
    const {rows,amend,db,machine}=await trial(t,source);
    const signs=rows.filter(r=>r.event==="Sign");
    assert.deepEqual(signs.map(r=>r.state),["Open","Signed"]);
    let n=0;
    for (const row of signs) {
      const c=row.claim.cells.find(c=>c.queue);
      assert.deepEqual(c.unknown,[]);
      const saved=c.values.find(v=>v.field==="saved.length").value;
      const sent=c.values.find(v=>v.field==="sent.cut.length").value;
      assert.ok(saved.formula);
      assert.deepEqual(sent,saved);
      if (!delta) assert.equal(valueText(sent,"Nat"),"start.stop − start.start");
      assert.throws(()=>amend(row,cells=>{
        const other=cells.find(c=>c.queue).values.find(v=>v.field==="sent.cut.length").value;
        other.formula=["+",other.formula,1];
      }),/Incomplete or conflicting/);
      for (const begin of [0,1,100,85000]) for (const seconds of [1,2,123,1398]) {
        const id="desk"+(++n),live=row.state==="Signed";
        const start={cue:"song",reel:"one",producer:"editor",start:begin,stop:begin+seconds,budget:seconds+2,live};
        db.createInstance(machine,id,start);
        const sign=dj=>db.dispatchEvent(machine,id,{kind:"Sign",payload:{dj},eventId:dj});
        if (live) sign("first");
        assert.equal(db.getState(id).state.tag,row.state);
        sign("host");
        const [req]=db.claimPendingOutbox(id,1,machine.protocol.command);
        assert.equal(db.getState(id).state.value.length,seconds+delta);
        assert.equal(req.payload.cut.length,seconds+delta);
        assert.equal(valueAt(sent,{start}),seconds+delta);
      }
    }
  }
});

test("a different cut length in the database defeats the whole account",async t=>{
  const {file}=fixture(t,air),{digest}=inductionPlan(gamma,file);
  const original=SqliteGammaStore.prototype.dispatchEvent;
  let changed=0;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(machine,id,...rest){
    const result=original.call(this,machine,id,...rest);
    changed+=this.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.cut.length',"+
      "json_extract(payload_json,'$.cut.length')+1) WHERE kind='Playout.add'").run().changes;
    return result;
  });
  const report=await eventRules(gamma,file,digest);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRules(report,digest),[]);
});

const sprint=readFileSync(join(import.meta.dirname,"../sprint/packet/baseline.gamma"),"utf8");
const edit=id=>{
  const {before,after}=edits.find(e=>e.id===id);
  assert.equal(sprint.split(before).length,2);
  return sprint.replace(before,after);
};

async function race(t,source=sprint) {
  const run=await trial(t,source);
  const {rows,report,plan,machine}=run;
  const lines=calculationLines(report,plan.digest);
  assert.ok(lines.every(l=>l.length<=126));
  let now=0,id=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"owner",nowMs:()=>now});
  t.after(()=>db.close());
  // The owner supplies both attempts and the exact outcome. Compare the
  // proposed equations, the state and the queued request independently.
  function check([elapsed,misses],[ms,gates],at,saved,sent=saved) {
    const start={heat:"B",bib:"27",first:{elapsed,misses}};
    const input={heat:"B",bib:"27",run:{elapsed:ms,misses:gates}};
    const key="desk"+(++id);
    now=0;
    db.createInstance(machine,key,start);
    const vars={start,input,now:at,saved:db.getState(key).state.value};
    assert.equal(vars.saved,90000);
    const matches=rows[0].claim.cells.filter(c=>!c.condition || matchesCondition(c.condition,vars));
    assert.equal(matches.length,1);
    const [c]=matches;
    assert.equal(c.queue.operation,"Board.post");
    assert.equal(c.calculation.cases.filter(p=>matchesRule(p.rule,vars)).length,1);
    const expected=([attempt,millis])=>({heat:"B",bib:"27",attempt,millis});
    const score=prefix=>Object.fromEntries(c.values.filter(v=>v.field.startsWith(prefix))
      .map(v=>[v.field.slice(prefix.length),valueAt(v.value,vars)]));
    assert.deepEqual(score("saved."),expected(saved));
    assert.deepEqual(score("sent.score."),expected(sent));
    now=at;
    db.dispatchEvent(machine,key,{eventId:"second",kind:"Second",payload:input});
    assert.deepEqual(db.getState(key).state,{tag:"Sending",value:expected(saved)});
    const [command,extra]=db.claimPendingOutbox(key,now,machine.protocol.command);
    assert.equal(extra,undefined);
    assert.equal(command.timeoutMs,5000);
    assert.deepEqual(command.payload,{score:expected(sent)});
  }
  return {...run,check,text:lines.join("\n")};
}

test("all computed alternatives, both ties and the exact deadline have checked SQLite examples",async t=>{
  const {rows,report,dir,check,text,amend}=await race(t);
  const [caller,alarm]=rows;
  assert.deepEqual(rows.map(r=>[r.event,r.targets,r.examples.length,r.complete]),
    [["Second",8,8,true],["Finish",1,1,true]]);
  for (const {claim,proof} of rows) {
    assert.ok(claim.cells.every(c=>!c.unknown.length));
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    const output=execFileSync("z3",["-in"],{input:script,encoding:"utf8"});
    assert.deepEqual(output.trim().split(/\s+/),proof.expected);
  }
  assert.match(text,/input.bib = start.bib and input.heat = start.heat/);
  assert.match(text,/B < A or \(B = A and input.run.misses < start.first.misses\)/);
  assert.match(text,/Finish alarm 90s .* \(1, A\).*Board.post.score.*bib, heat from start.*attempt, millis.*Timeout 5s/);
  const exact=caller.examples.find(x=>x.inputs.at(-1).atMs===90000);
  const score=({elapsed,misses})=>elapsed+2500*misses;
  assert.ok(score(exact.inputs.at(-1).event.payload.run)<score(exact.context.first));
  assert.equal(exact.request.payload.score.attempt,1);
  const [fired]=alarm.examples;
  assert.ok(fired.context.first.misses>0);
  assert.notEqual(fired.context.bib,fired.context.heat);
  assert.equal(fired.inputs.at(-1).event.payload.at,90000);
  assert.equal(fired.request.payload.score.millis,score(fired.context.first));
  check([39502,2],[42002,1],89999,[2,44502]);
  check([42002,1],[39502,2],1,[1,44502]);
  check([42002,1],[42002,1],10,[1,44502]);
  check([39000,0],[38000,1],1,[1,39000]);
  check([2000,0],[1999,0],89999,[2,1999]);
  check([2000,0],[1999,0],90000,[1,2000]);
  check([2000,0],[1999,0],90001,[1,2000]);

  for (const change of [
    c=>c.calculation.cases.pop(),
    c=>c.calculation.cases.push(c.calculation.cases[1]),
    c=>c.calculation.cases[2].take=true,
    c=>c.calculation.test[1][0]="<=",
    c=>c.values.find(v=>v.field==="sent.score.bib").value.key="start.heat",
    c=>c.values.find(v=>v.field==="saved.attempt").value.formula[2]=1,
    c=>c.values.find(v=>v.field==="sent.score.millis").value.formula[2]=0,
    c=>c.values.find(v=>v.field==="timeout").value.literal++,
  ]) assert.throws(()=>amend(caller,cells=>change(cells.find(c=>c.queue))),/calculation|conflicting/);
  assert.throws(()=>amend(alarm,([c])=>{
    c.values.find(v=>v.field==="sent.score.millis").value={key:"start.first.elapsed"};
  }),/conflicting/);
  for (const change of [
    rows=>rows[0].examples.pop(),
    rows=>rows[1].claim.delayMs++,
    rows=>rows[0].claim.cells[0].calculation.cases.reverse()
  ]) {
    const stale=structuredClone(report);
    change(stale.rows);
    assert.deepEqual(calculationLines(stale,report.digest),[]);
  }
});

test("the penalty, raw second reading, two tie rules, cutoff and submitted value change independently",async t=>{
  for (const [id,pattern,...example] of [
    ["8080a8839421",/misses × 2000/,[39502,2],[42002,1],1,[1,43502]],
    ["9e4553229e8c",/C=input.run.elapsed\.[\s\S]*C < A/,[39000,0],[38000,1],1,[2,40500]],
    ["e53212da4417",/now < saved and B < A, else/,[39502,2],[42002,1],1,[1,44502]],
    ["56939f042a69",/input.run.misses ≤ start.first.misses/,[42002,1],[42002,1],10,[2,44502]],
    ["2a9d2bba19e5",/now ≤ saved/,[2000,0],[1999,0],90000,[2,1999]],
    ["6096ab7fda49",/On match queue \(1, A\)/,[2000,0],[1999,0],1,[2,1999],[1,2000]],
    ["ff78910f1421",/take \(2, B\) if now < saved/,[39502,2],[42002,1],1,[2,44502]],
    ["f237f22715f9",/B ≤ A and \(B ≠ A or/,[39502,2],[42002,1],1,[2,44502]]
  ]) {
    const {check,text}=await race(t,edit(id));
    assert.match(text,pattern,id);
    check(...example);
  }
});

test("separate alarm equations, re-entry and additional request arguments cannot disappear into a common record",async t=>{
  const changed=await race(t,edit("404c187c461c"));
  assert.match(changed.text,/reenter with saved, rearm Finish in 90s/);
  const stray=changed.rows[0].examples.find(x=>!x.request);
  assert.equal(stray.prior.value,90000);
  assert.ok(stray.inputs.at(-1).atMs>0);
  assert.equal(stray.timers[0].due,90000+stray.inputs.at(-1).atMs);
  assert.match((await race(t,edit("eb632b072854"))).text,/input.bib = start.bib or input.heat = start.heat/);
  assert.match((await race(t,edit("04f77f95c53b"))).text,/Finish alarm 90s .* \(1, start.first.elapsed\)/);
  assert.match((await race(t,sprint.replace("post(only, timeout: 5s)","post(only, timeout: 7s)"))).text,
    /Timeout 5s on Second, 7s on Finish/);
  const extra=sprint.replace("post(score: Score,","post(score: Score, course: Nat,")
    .replace("post(best,","post(best, 7,").replace("post(only,","post(only, 8,");
  const {rows,text}=await race(t,extra);
  assert.deepEqual(rows.map(r=>r.claim.cells.find(c=>c.queue).values.find(v=>v.field==="sent.course").value.literal),[7,8]);
  assert.equal(text,"");
});

test("an optional radio cut has a real short, exact and trimmed example plus the empty case",async t=>{
  const source=readFileSync(join(import.meta.dirname,"../auto-holdout/radio/app.gamma"),"utf8");
  const {rows,report}=await trial(t,source);
  const row=rows.find(r=>r.event==="Take");
  const lines=calculationLines(report,report.digest).join("\n");
  assert.match(lines,/saved is present/);
  assert.match(lines,/start.window − 5/);
  assert.match(lines,/Timeout 3s. Safe until start.air_time/);
  const results=[];
  for (const {prior,request,context} of row.examples) {
    if (prior.value.tag==="None") {
      assert.equal(request,undefined);
      results.push("empty");
      continue;
    }
    const cut=prior.value.value, limit=context.window-5;
    results.push(Math.sign(cut.seconds-limit));
    assert.equal(request.safeUntilMs,context.airTime);
    assert.deepEqual(request.payload.cue,{track:cut.track,station:context.station,slot:context.slot,
      seconds:Math.min(cut.seconds,limit),fade:cut.seconds>limit});
  }
  assert.deepEqual(new Set(results),new Set(["empty",-1,0,1]));
});

test("a caller with only one exit can still choose between several results",async t=>{
  const direct=sprint.replace(/if report\.heat[^{}]+\{[^{}]*\} else \{/,"")
    .replace("enter Sending(best)\n      }","enter Sending(best)");
  assert.notEqual(direct,sprint);
  const {rows,text,check}=await race(t,direct);
  assert.equal(rows[0].claim.cells.length,1);
  assert.equal(rows[0].examples.length,7);
  assert.match(text,/Waiting \+ Second .*enter Sending/);
  check([39502,2],[42002,1],89999,[2,44502]);
  check([42002,1],[42002,1],1,[1,44502]);
});

test("a changed request only on the alarm invalidates the entire calculation account",async t=>{
  const {file}=fixture(t,sprint),{digest}=inductionPlan(gamma,file);
  const proto=SqliteGammaStore.prototype,original=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args){
    original.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET timeout_ms=1 WHERE kind='Board.post' AND "+
      "EXISTS (SELECT 1 FROM timers WHERE status='Fired')").run().changes;
  });
  const report=await eventRules(gamma,file,digest);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRules(report,digest),[]);
  assert.deepEqual(calculationLines(report,digest),[]);
});

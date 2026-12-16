// Exercise actual claims on both sides of the ticket cutoff. The
// generated handler alone cannot say whether the adapter ran twice.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { lossTrial } from "../../compiler/bin/model/after-read.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { retryHandoffs,retryLines } from "../../compiler/bin/model/retry-handoffs.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const desk=readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
const loss="on Press.book::{TimedOut | UncertainCrash} => ";
const retry=(id="order")=>desk.replace(loss+"{ enter CheckWithPress(winner) }",loss+`{
      send Press.book(${id}, winner, timeout: 3s, safe_until: cutoff(winner))
      enter Booking(winner)
    }`);

function prefix(expires=10001) {
  const run={artwork:"foundry",copies:5};
  return [
    {atMs:0,init:{budget:3100,run,due:20000,order:"spring"}},
    {atMs:0,event:{kind:"Press.quote.pier::Offered",attemptId:1,claimGen:1,
      payload:{cents:3000,expires,press:"Pier",ready:15000,run,ticket:"T-30"}}},
    {atMs:10000,event:{kind:"Select",timerId:1,payload:{at:10000}}}
  ];
}

async function arrange(t,source,inputs=prefix()) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-retries-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,source);
  const p=await enforcedProgram(bin,file);
  const seeds={groups:new Map([[0,[inputs]]]),gaps:[]};
  const r=await retryHandoffs(bin,file,p.info.digest,seeds);
  assert.deepEqual(r.gaps,[],r.error);
  return {p,file,dir,r,seeds};
}

test("on restart the same booking goes out twice while a timeout can run out the clock",async t=>{
  const inputs=prefix(), {r}=await arrange(t,retry(),inputs);
  assert.equal(r.status,"sampled",r.error);
  assert.deepEqual(r.explored,{runs:3,extensions:1});
  assert.equal(r.rows.length,3);
  const [crash,expired,later]=r.rows;
  for (const row of r.rows) {
    assert.equal(row.write.kind,"Press.book");
    assert.equal(row.write.attemptId,3);
    assert.equal(row.write.atMs,10000);
    assert.equal(row.trace[3].event.attemptId,row.write.attemptId);
    assert.equal(row.trace[3].event.kind,"Press.book::"+row.loss);
    assert.equal(row.trace[3].event.claimGen,1);
    assert.equal(row.afterLoss.state.tag,"Booking");
    const second=row.instead??row.expired;
    assert.equal(second.attemptId,4);
    assert.equal(second.kind,row.write.kind);
    assert.deepEqual(second.payload,row.write.payload);
  }
  assert.deepEqual(crash.trace.slice(0,3),inputs);
  assert.deepEqual(expired.trace.slice(0,3),inputs);
  assert.deepEqual(inputs,prefix());
  assert.deepEqual(crash.reboots,[{kind:"Press.book",attemptId:3,atMs:10000,boot:1}]);
  assert.deepEqual([crash.instead.atMs,crash.instead.boot],[10000,2]);
  assert.equal(expired.instead,undefined);
  assert.equal(expired.expired.safeUntilMs,10001);
  assert.deepEqual(expired.trace[4],{atMs:13000,event:{kind:"Press.book::Expired",
    attemptId:4,claimGen:1,payload:{at:13000}}});
  assert.equal(expired.afterExpiry.state.tag,"NoOffer");
  assert.equal(later.laterDatesFrom,1);
  assert.deepEqual(later.reboots,[]);
  assert.deepEqual([later.instead.atMs,later.instead.safeUntilMs,later.instead.boot],[13000,13001,1]);
  assert.deepEqual(later.trace.slice(0,3).map(x=>x.atMs),[0,0,10000]);
  assert.equal(later.trace[1].event.payload.cents,3000);
  assert.equal(later.trace[1].event.payload.run.copies,5);
  assert.match(retryLines(r)[0],/worker replacement.*called again with identical/);
  assert.match(retryLines(r)[1],/timeout.*called again with identical/);
  assert.match(retryLines(r)[2],/expired before handoff/);
});

test("the original asks the caller to check and the edit can change request data",async t=>{
  const {p,file,r,seeds}=await arrange(t,desk);
  assert.equal(r.status,"unreached");
  assert.deepEqual(retryLines(r),[]);
  assert.equal((await retryHandoffs(bin,file,p.info.digest+"x",seeds)).status,"unverified");
  const bad=await arrange(t,retry("winner.ticket"),prefix(13000));
  assert.equal(bad.r.rows[1].expired.safeUntilMs,13000);
  assert.equal(bad.r.rows[1].afterExpiry.state.tag,"NoOffer");
  const again=bad.r.rows.filter(x=>x.instead);
  assert.equal(again.length,2);
  for (const row of again) {
    assert.equal(row.write.payload.order,"spring");
    assert.equal(row.instead.payload.order,"T-30");
  }
  assert.match(retryLines(bad.r)[0],/different arguments/);
});

test("a queue rewrite on the recovery step cannot count as a repeated request",async t=>{
  const {p,file,dir}=await arrange(t,retry());
  const fresh=await program(bin,file,p), m=fresh.machine;
  fresh.machine={...m,step(state,event,...args) {
    const r=m.step(state,event,...args);
    if (event.kind!=="Press.book::UncertainCrash") return r;
    return {...r,outboxCmds:r.outboxCmds.map(c=>({...c,payload:{...c.payload,order:"winter"}}))};
  }};
  await assert.rejects(lossTrial(p,fresh,dir,{start:{inputs:prefix()}},"UncertainCrash"),RequestMismatch);
});

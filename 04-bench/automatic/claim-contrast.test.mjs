import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {test} from "node:test";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {claimRuleLines,claimContrast,claimContrastLines,checkedClaimContrasts} from "../../compiler/bin/model/claim-contrast.mjs";
import {proveClaim} from "../../compiler/bin/model/claim-contrast-proof.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {programs} from "../exp12-transfer/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const source=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const transfer=programs(source("exp12-transfer/original.gamma"));
const lantern=`
module Lantern
version 1
type Window { last_call: Instant, lights_out: Instant }
event { Signal { blue: Bool } Wait }
external Lamp {
  send blink(blue: Bool, timeout: Duration, safe_until: Instant) -> Lit | TimedOut | UncertainCrash | Expired
}
states v1 { Ready(Window) Lighting terminal Done }
machine Lantern uses Lamp {
  init() => enter Ready(Window { last_call: now + 40ms, lights_out: now + 44ms })
  state Ready(w) {
    on Wait => stay Ready(w)
    on Signal(s) => {
      if now < w.last_call {
        send Lamp.blink(s.blue, timeout: 2s, safe_until: w.lights_out)
        enter Lighting
      } else { enter Done }
    }
  }
  state Lighting {
    ignore Wait
    ignore Signal
    on Lamp.blink::{Lit | TimedOut | UncertainCrash | Expired} => enter Done
  }
}
`;

async function inspect(t,body=lantern) {
  const {file,dir}=fixture(t,body);
  const plan=inductionPlan(gamma,file,undefined,{events:true}), {digest}=plan;
  const evidence={eventRules:await eventRules(gamma,file,digest,undefined,{direct:true})};
  assert.equal(evidence.eventRules.status,"analyzed",evidence.eventRules.error);
  const run=out=>claimContrast(gamma,file,digest,evidence,out);
  const report=JSON.parse(JSON.stringify(await run(dir)??null));
  const rows=checkedClaimContrasts(report,digest);
  return {file,plan,digest,run,report,rows,evidence,dir,lines:claimContrastLines(report,digest)};
}

function checked({report,rows,dir},origin,shift) {
  assert.equal(report.status,"sampled",report.error??report.gaps.join(" "));
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.deepEqual([row.from,row.shiftMs],[origin,shift]);
  assert.equal(report.explored.stores,row.points.length);
  rerunProof(row,dir,["sat","unsat","sat","unsat","unsat"]);
  return row;
}

for (const {id,source:body} of transfer.filter(x=>["original","m02","m03","m07","m10","m12"].includes(x.id)))
  test(id+" changes only the worker clock on each of two queues",async t=>{
    const r=await inspect(t,body), moves=id==="m07";
    const row=checked(r,moves?"queue":"saved",0);
    assert.equal(claimRuleLines(r.report,r.digest)[0],"Proved · From a fresh start with ordered clocks, whenever Scanning + Scan queues Fleet.hold, safe_until = "+(moves?"queue time + 90000 ms":"saved.deadline")+".");
    assert.deepEqual(claimRuleLines(r.report,"old"),[]);
    const {history,early,late,points}=row;
    assert.deepEqual([row.openedAtMs,row.savedMs,row.offsets],[0,90000,{"saved.deadline":90000}]);
    assert.deepEqual([early.atMs,late.atMs],[0,89999]);
    assert.deepEqual(row.reads.map(c=>c.kind),["Fleet.inspect"]);
    const order=history[1].state.value.order;
    const hold={attemptId:2,kind:"Fleet.hold",payload:{order},readonly:false,timeoutMs:5000};
    assert.deepEqual(early.command,{...hold,safeUntilMs:90000});
    assert.deepEqual(late.command,{...hold,safeUntilMs:moves?179999:90000});
    const expected=[
      ["early",89999,89999],["early",90000,90000],
      ["late",89999,89999],["late",90000,90000],
      ...(moves?[["late",179998,179998],["late",179999,179999],["late",179998,179999]]:
        [["late",89999,90000]]),
    ];
    assert.deepEqual(points.map(p=>[p.queue,p.claimedAtMs,p.atMs]),expected);
    for (const point of points) {
      const until=moves && point.queue==="late"?179999:90000;
      const claim={instanceId:"sample",...hold,safeUntilMs:until,claimGen:1};
      const {atMs}=point;
      assert.deepEqual(point.claim,claim);
      assert.equal(point.leaseUntilMs,point.claimedAtMs+point.leaseMs);
      if (atMs<until) {
        assert.equal(point.status,"adapter");
        assert.deepEqual(point.calls,[{...claim,atMs,boot:1}]);
        assert.deepEqual(point.delivered,[]);
        assert.deepEqual(point.state,{tag:"Reserving",value:order});
      } else {
        assert.equal(point.status,"expired");
        assert.deepEqual(point.calls,[]);
        assert.deepEqual(point.delivered,[{atMs,event:{kind:"Fleet.hold::Expired",payload:{at:atMs},attemptId:2,claimGen:1}}]);
        assert.deepEqual(point.state,{tag:"Finished",value:{status:"Expired",bikes:0,code:""}});
      }
    }
    assert.match(r.lines[0],moves?/Moving Scan.*89999 ms.*90000 ms to 179999 ms.*first request expired.*second called/:
      /claim 1 ms before saved.deadline.*claim or handoff.*Expired without a call/);
  });

test("two reads before the same dispatch shift are also observed",async t=>{
  const body=source("auto-holdout/supply/app.gamma").replace("safe_until: offer.deadline","safe_until: now + 90s");
  const row=checked(await inspect(t,body),"queue",0);
  assert.deepEqual(row.reads.map(c=>c.kind),["Pool.stock","Pool.space"]);
  assert.equal(row.early.command.safeUntilMs,90000);
  assert.equal(row.late.command.safeUntilMs,179999);
  const calls=row.points.filter(x=>x.atMs===90000);
  assert.deepEqual(calls.map(c=>c.status),["expired","adapter"]);
  assert.deepEqual(calls[1].calls[0].payload,{load:row.history.at(-1).state.value.move});
});

test("an intentionally separate camera date is fixed two seconds beyond the pairing date",async t=>{
  const row=checked(await inspect(t,source("wildlife/crossing.gamma")),"saved",2000);
  assert.deepEqual(row.offsets,{"saved.pair_by":4000,"saved.shoot_by":6000});
  assert.deepEqual(row.points.map(p=>p.status),["adapter","adapter","adapter","adapter","adapter","expired","expired"]);
});

test("an unconditional send can still expire exactly at its saved date",async t=>{
  const body=lantern.replace("if now < w.last_call {","").replace("} else { enter Done }","")
    .replace("safe_until: w.lights_out","safe_until: w.last_call");
  const r=await inspect(t,body), row=checked(r,"saved",0);
  assert.equal(row.key,"saved.last_call");
  assert.deepEqual(row.points.map(p=>p.status),["adapter","expired","adapter","expired","expired"]);
});

test("an untried stay changes one date but preserves the independent write cutoff",async t=>{
  const body=lantern.replace("stay Ready(w)","stay Ready(w with { last_call: now + 40ms })");
  const r=await inspect(t,body), row=checked(r,"saved",0);
  assert.deepEqual(row.offsets,{"saved.lights_out":44});
  assert.equal(row.key,"saved.lights_out");
  assert.ok(r.report.gaps.some(s=>s.includes("saved.last_call")));
  assert.doesNotMatch(r.lines[0],/saved.last_call/);
});

for (const [name,body,base,shift,early,late] of [
  ["a later saved date",lantern,"saved",4,44,44],
  ["an earlier saved date",lantern.replace("now + 44ms","now + 33ms"),"saved",-7,33,33],
  ["a shorter period starting at issue",lantern.replace("safe_until: w.lights_out","safe_until: now + 32ms"),"queue",-8,32,71],
  ["a same-state re-entry that retains the dates",lantern.replace("stay Ready(w)","enter Ready(w)"),"saved",4,44,44],
]) test(name+" has an exact equation",async t=>{
  const r=await inspect(t,body);
  const row=checked(r,base,shift);
  assert.equal(row.key,"saved.last_call");
  assert.deepEqual([row.early.command.safeUntilMs,row.late.command.safeUntilMs],[early,late]);
  for (const p of row.points) {
    const called=p.atMs<(p.queue==="early"?early:late);
    assert.equal(p.calls.length,Number(called));
    assert.equal(p.delivered.length,Number(!called));
  }
  assert.doesNotMatch(r.lines[0],/mistake|wrong|fault|should|always|never/i);
});

// Run the real adapter to completion without the analysis runner.
// All replies lead to Done, so a state-only check would miss expiry.
test("an independent pump distinguishes lease time, adapter start and reply",async t=>{
  const r=await inspect(t), row=checked(r,"saved",4);
  const {machine}=await enforcedProgram(gamma,r.file);
  for (const point of row.points) {
    let now=0;
    const events=[],calls=[];
    class Worker extends SqliteGammaStore {
      claimPendingOutbox(...args) {
        const group=super.claimPendingOutbox(...args);
        assert.equal(now,point.claimedAtMs);
        now=point.atMs;
        return group;
      }
    }
    const store=new Worker({dbPath:":memory:",bootId:"fresh",nowMs:()=>now,
      enforceClockOrder:true,onTrace:step=>events.push(step.eventKind)});
    try {
      const runner=createRunner(machine,store,{
        execEmit(){assert.fail("Unexpected emission");},
        async execSend(claim){calls.push([claim.kind,claim.payload,now]);return {tag:"Lit"};},
      });
      runner.create("lantern",{});
      now=row[point.queue].atMs;
      runner.dispatch("lantern",{kind:"Signal",eventId:"blue",payload:{blue:true}});
      now=point.claimedAtMs;
      await runner.pump("lantern");
      const result=store.db.prepare("SELECT status, claim_gen, safe_until_ms, lease_until_ms FROM outbox").get();
      assert.deepEqual({...result},{status:"Settled",claim_gen:1,safe_until_ms:44,
        lease_until_ms:point.claimedAtMs+store.leaseDurationMs});
      assert.equal(events.at(-1),point.atMs<44?"Lamp.blink::Lit":"Lamp.blink::Expired");
      assert.deepEqual(calls,point.atMs<44?[["Lamp.blink",{blue:true},point.atMs]]:[]);
      assert.equal(point.calls.length,calls.length);
    } finally { store.close(); }
  }
});

for (const [name,body] of [
  ["a changed cutoff date on an untried stay",lantern.replace("stay Ready(w)","stay Ready(w with { lights_out: now + 44ms })")],
  ["an input-dependent issue time rule",lantern.replace("safe_until: w.lights_out","safe_until: if s.blue { w.lights_out } else { now + 30ms }")],
  ["an alarm beside the write",lantern.replace("state Lighting {","state Lighting after 8ms => GiveUp {\n    on GiveUp => enter Done")],
  ["a write already expired at queue time",lantern.replace("safe_until: w.lights_out","safe_until: now")],
]) test(name+" leaves the control open",async t=>{
  const {report,rows,lines}=await inspect(t,body);
  assert.equal(report.status,"open",report.error);
  assert.deepEqual([rows,lines],[[],[]]);
});

test("a changed origin, equation or saved instant fails the independent proof",async t=>{
  const r=await inspect(t);
  const {state,event,line,operation,key,offsets,from,shiftMs}=checked(r,"saved",4);
  const claim={state,event,line,operation,key,offsets,from,shiftMs};
  assert.ok(proveClaim(r.plan,claim));
  for (const change of [
    {shiftMs:5},{from:"queue"},{key:"saved.lights_out"},{offsets:{...offsets,"saved.last_call":41}},
    {offsets:{"saved.last_call":40}},
  ]) assert.equal(proveClaim(r.plan,{...claim,...change}),undefined);
});

test("the long views suppress stale or unlinked handoffs even after re-stamping",async t=>{
  const {report,digest,run,file}=await inspect(t);
  assert.equal(checkedClaimContrasts(report,digest).length,1);
  assert.deepEqual(checkedClaimContrasts(report,"other"),[]);
  for (const damage of [
    r=>r.points.pop(),r=>r.points[0].claim.claimGen++,r=>r.points[1].calls.pop(),
    r=>r.points.at(-1).delivered[0].event.payload.at--,r=>r.points.at(-1).claimedAtMs++,
    r=>r.points.at(-1).leaseUntilMs++,r=>r.points.at(-1).state.tag="Ready",
    r=>r.history.at(-1).state.value.lastCall++,r=>r.late.command.payload.blue=!r.late.command.payload.blue,
    r=>r.input.eventId+="!",r=>r.points[1].prefix="",r=>r.early.atMs=r.late.atMs,
    r=>r.shiftMs++,r=>r.proof.expected.pop(),r=>r.proof.digest+="!",
  ]) {
    const changed=structuredClone(report);
    delete changed.evidence;
    damage(changed.rows[0]);
    changed.evidence=hash(JSON.stringify(changed));
    assert.deepEqual(claimContrastLines(changed,digest),[]);
  }
  writeFileSync(file,lantern.replace("44ms","45ms"));
  assert.equal((await run()).status,"unverified");
});

for (const fault of ["cutoff after a pause","lease","expiry timestamp"]) test("changed "+fault+" contradicts the control",async t=>{
  const {run,digest}=await inspect(t);
  const proto=SqliteGammaStore.prototype;
  let hit=false;
  if (fault==="cutoff after a pause") {
    const check=proto.checkHandoff;
    t.mock.method(proto,"checkHandoff",function(c,claimed,now){
      const active=check.call(this,c,claimed,now);
      if (now>claimed) {hit=true;c.safeUntilMs++;}
      return active;
    });
  } else if (fault==="lease") {
    const claim=proto.claimPendingOutbox;
    t.mock.method(proto,"claimPendingOutbox",function(...args){
      const result=claim.apply(this,args);
      hit=true;
      this.db.prepare("UPDATE outbox SET lease_until_ms=lease_until_ms+1").run();
      return result;
    });
  } else {
    const dispatch=proto.dispatchEvent;
    t.mock.method(proto,"dispatchEvent",function(machine,id,event){
      if (event.kind==="Lamp.blink::Expired") {hit=true;event={...event,payload:{at:event.payload.at+1}};}
      return dispatch.call(this,machine,id,event);
    });
  }
  const report=await run();
  assert.ok(hit);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedClaimContrasts(report,digest),[]);
});

test("ordinary review shows when a queued cutoff follows the caller clock",t=>{
  const {file,dir}=fixture(t,transfer.find(x=>x.id==="m07").source);
  const text=execFileSync(gamma,["review",file,"--out",join(dir,"out")],{encoding:"utf8",maxBuffer:16<<20});
  const r=JSON.parse(readFileSync(join(dir,"out/report.json")));
  for (const lines of [text,decisionLines(r).join(" ")]) {
    const body=lines.replace(/\s+/g," ");
    assert.match(body,/Scanning \+ Scan queues Fleet.hold, safe_until = queue time \+ 90000 ms/);
    assert.match(body,/Moving Scan from 0 ms to 89999 ms moved Fleet.hold’s cutoff from 90000 ms to 179999 ms/);
  }
  assert.match(brief(r),/expired after Scan at 0 ms, called the adapter after Scan at 89999 ms/);
  r.evidence.claimContrast.rows[0].points.pop();
  assert.doesNotMatch(brief(r),/expired after Scan/);
  assert.doesNotMatch(decisionLines(r).join(" "),/safe_until = queue time/);
});

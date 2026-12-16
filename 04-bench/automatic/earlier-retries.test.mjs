import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createManagedMachine, SqliteGammaStore } from "../../runtime/src/index.ts";
import { afterInput } from "../../compiler/bin/model/after-input.mjs";
import { earlierWrites } from "../../compiler/bin/model/earlier-writes.mjs";
import { exchangeGroups } from "../../compiler/bin/model/exchange-proof.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { solve } from "../../compiler/bin/model/source-prefix.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const original = resolve(import.meta.dirname,"../exp2-payout/payout.gamma");
const budget = "Checks.cancel_budget", compliance = "Checks.cancel_compliance";
const find = (r,op,target) => r.rows.find(x => x.event === op+"::Drained" && x.operation === target);
const limits = { bytes:8<<20, sites:384, handlers:192, groups:24, fields:24 };

const dir = mkdtempSync(join(tmpdir(),"earlier-retries-"));
test.after(() => rmSync(dir,{recursive:true,force:true}));
const data = stripped("04-bench/exp2-payout/payout.gamma");
writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
function save(name,source) {
  const path = join(dir,name+".gamma");
  writeFileSync(path,source);
  return path;
}

let report;
test.before(() => {
  const result = invoke(dir,gamma,["review",save("entry",data),"--json","--out","review"]);
  assert.equal(result.status,0,result.stderr);
  report = JSON.parse(result.stdout).evidence.currentExchanges;
  assert.equal(report.status,"analyzed",report.error);
});

async function prepare(file) {
  const p = await program(gamma,file,await program(gamma,file));
  const plan = inductionPlan(gamma,file,p.info.digest);
  const groups = exchangeGroups(plan,p,limits,new Set());
  return {p,plan,groups};
}

test("the source-closed count invariant separately bounds both cancellation operations",async () => {
  const {proof,status,single,operations} = report.afterInput;
  assert.equal(status,"proved");
  assert.deepEqual(single.map(q=>q.operation).sort(),[budget,compliance]);
  const script = readFileSync(join(dir,"review/current/after-input.smt2"),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(solve(script,limits).split("\n"),proof.expected);
  for (const {state,operation,maxLive,query} of single) {
    assert.equal(state,"Draining");
    assert.equal(maxLive,1);
    const self = find(report,operation,operation);
    assert.equal(self.reachability,"excluded");
    assert.deepEqual(self.earlierWrite,{status:"excluded",basis:"onlyLiveOnRoute"});
    assert.equal(proof.expected[query],"unsat");
    const i = operations.indexOf(operation);
    const at = script.indexOf("; live limit for " + operation + " in " + state);
    assert.ok(at>0 && i>=0);
    // A stronger zero bound cannot follow from this invariant.
    const bad = script.slice(0,at) + script.slice(at).replace("(> pending"+i+" 1)","(> pending"+i+" 0)");
    assert.equal(solve(bad,limits).split("\n")[query],"sat");
  }
  const text = exchangeMessages(report).join("\n");
  assert.match(text,/at most one live attempt per operation/);
  assert.match(text,/was already queued/);
});

test("a second cancellation weakens one limit, as does a possibly deferred reply",async () => {
  const line = "send Checks.cancel_budget(req, bh.check_id, timeout: 5s)";
  const start = data.indexOf("    on Cancel => {");
  const extra = data.slice(0,start)+data.slice(start).replace(line,line+"\n        "+line);
  assert.notEqual(extra,data);
  for (const mode of ["extra","defer","size"]) {
    const {p,plan,groups} = await prepare(save(mode,mode === "extra" ? extra : data));
    if (mode === "defer") p.machine.source.states.Draining.defer.push(budget+"::TimedOut");
    const result = afterInput(plan,p.machine,groups,mode === "size" ? {...limits,bytes:24} : limits);
    if (mode === "size") {
      assert.equal(result.summary.status,"open");
      assert.equal(result.retireOnly,undefined);
    } else {
      assert.equal(result.summary.status,"proved",result.summary.error);
      assert.deepEqual(result.summary.single.map(q=>q.operation),[compliance]);
    }
    await earlierWrites(plan,p.machine,p,groups,result.retireOnly);
    const report = {rows:groups.map(g=>g.row)};
    assert.equal(find(report,budget,budget).earlierWrite.status,"open");
    if (mode === "extra") {
      const s = new SqliteGammaStore({dbPath:":memory:",bootId:"extra",nowMs:()=>0});
      try {
        s.createInstance(p.machine,"id",{req:"case",amount:4});
        s.dispatchEvent(p.machine,"id",{kind:"Cancel"});
        const commands = s.claimPendingOutbox("id",0,p.machine.protocol.command);
        assert.equal(commands.filter(c=>c.kind===budget).length,2);
        assert.equal(commands.filter(c=>c.kind===compliance).length,1);
      } finally { s.close(); }
    }
  }
});

test("old proposals cannot certify a removed retry, a cancelled attempt or a changed handoff",async t => {
  const deliver = compliance+"::Drained";
  const noRetry = data.replace("on Checks.cancel_budget::{TimedOut | UncertainCrash} => {",
    "on Checks.cancel_budget::TimedOut => stay Draining(d)\n    on Checks.cancel_budget::UncertainCrash => {");
  const reenter = data.replace("stay Draining { budget: Some(bh), compliance: None, target: d.target }",
    "enter Draining { budget: Some(bh), compliance: None, target: d.target }");
  const request = async source => {
    const {p,plan,groups} = await prepare(save("candidate",source));
    const g = groups.find(g=>g.row.event===deliver && g.row.operation===budget);
    // Deliberately reuse just the original proposal against other code.
    g.row.example = find(report,compliance,budget).example;
    await earlierWrites(plan,p.machine,p,[g]);
    return g.row.earlierWrite;
  };
  for (const source of [noRetry,reenter]) {
    assert.notEqual(data,source);
    assert.equal((await request(source)).status,"open");
  }
  const prototype = SqliteGammaStore.prototype;
  const {claimPendingOutbox,dispatchEvent} = prototype;
  let claims = 0;
  t.mock.method(prototype,"claimPendingOutbox",function(...args) {
    const calls = claimPendingOutbox.apply(this,args);
    for (const c of calls) if (c.attemptId === 4) { claims++; c.timeoutMs += 20; }
    return calls;
  });
  assert.equal((await request(data)).status,"open");
  assert.ok(claims);
  t.mock.restoreAll();

  let advanced = 0;
  t.mock.method(prototype,"dispatchEvent",function(machine,id,event) {
    if (event.kind === deliver) {
      const calls = this.claimPendingOutbox(id,this.nowMs(),machine.protocol.command);
      advanced += calls.filter(c=>c.attemptId===5).length;
    }
    return dispatchEvent.call(this,machine,id,event);
  });
  assert.equal((await request(data)).status,"open");
  assert.equal(advanced,1);
});

test("routes and answer tags need no special spelling",() => {
  const source = data.replaceAll("Checks","Ports").replaceAll("cancel_budget","close_a")
    .replaceAll("cancel_compliance","close_b").replaceAll("Drained","Ack");
  const result = invoke(dir,gamma,["review",save("changed",source),"--json"]);
  assert.equal(result.status,0,result.stderr);
  const {currentExchanges:r} = JSON.parse(result.stdout).evidence;
  assert.equal(r.status,"analyzed",r.error);
  const answers = r.rows.filter(x=>x.event.endsWith("::Ack"));
  assert.equal(answers.length,4);
  for (const {request,operation,earlierWrite:e} of answers) {
    if (request === operation) assert.equal(e.basis,"onlyLiveOnRoute");
    else assert.equal(e.status,"observed");
  }
});

// Use the managed client and its real AbortSignals. No adapter returns a
// TimedOut tag. Both initial claims must be committed before handoff #3.
test("an earlier Pending sibling retry survives either first Drained",async t => {
  const {p:{machine}} = await prepare(original);
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
  for (const [op,other,answer,later,at] of [[compliance,budget,4,5,5001],[budget,compliance,5,6,5003]]) {
    const prior = find(report,op,other).earlierWrite;
    assert.equal(prior.status,"observed");
    const e = prior.example;
    assert.deepEqual(e.pendingBefore,[later]);
    assert.deepEqual(e.pendingAfter,[later]);
    assert.deepEqual(e.calls.map(c=>[c.kind,c.attemptId,c.atMs,c.queuedBefore]),[[other,later,at,true]]);
    assert.equal(e.inputs.at(-1).event.attemptId,answer);
    assert.equal(e.inputs.at(-1).event.kind,op+"::Drained");
    const id = "sample", start = Date.now(), now = () => Date.now()-start;
    const timers = t.mock.timers, seen = [], events = [], waiting = new Map(), pumps = [];
    const read = () => client.store.db.prepare("SELECT attempt_id AS id,status FROM outbox WHERE attempt_id>=3 ORDER BY id")
      .all().map(row=>[row.id,row.status]);
    const client = createManagedMachine(machine,{db:":memory:",nowMs:now,externals:{},
      onTrace:r=>events.push([r.eventKind,r.nowMs])},{
      execEmit(){},
      execSend(c,ctx) {
        seen.push({...c,atMs:now()});
        if (c.attemptId === 3) {
          assert.deepEqual(read(),[[3,"Dispatched"],[4,"Dispatched"]]);
          timers.tick(2);
        }
        if (c.attemptId === later) return Promise.resolve({tag:"Drained"});
        const deferred = Promise.withResolvers();
        waiting.set(c.attemptId,{...deferred,signal:ctx.signal});
        return deferred.promise;
      },
    });
    try {
      client.create(id,e.inputs[0].init);
      client.dispatch(id,{kind:"Cancel"});
      pumps.push(client.runner.pump(id));
      timers.tick(5000-now());
      await turn();
      assert.ok(waiting.get(3).signal.aborted && !waiting.get(4).signal.aborted);
      if (answer === 5) {
        pumps.push(client.runner.pump(id));
        timers.tick(2);
        await turn();
        assert.ok(waiting.get(4).signal.aborted);
      }
      timers.tick(1);
      assert.equal(now(),at);
      assert.deepEqual(seen,e.timing.calls);
      assert.deepEqual(read().filter(([i])=>i>=answer),[[answer,"Dispatched"],[later,"Pending"]]);
      assert.ok(!waiting.get(answer).signal.aborted);
      waiting.get(answer).resolve({tag:"Drained"});
      await Promise.all(pumps);
      assert.deepEqual(events.slice(1),e.inputs.slice(1).map(i=>[i.event.kind,i.atMs]));
      assert.deepEqual(read().filter(([i])=>i>=answer),[[answer,"Settled"],[later,"Pending"]]);
      assert.equal(seen.length,e.timing.calls.length);
      await client.runner.pump(id);
      assert.deepEqual({...seen.at(-1),queuedBefore:true},e.calls[0]);
      assert.equal(client.get(id).state.tag,"Cancelled");
    } finally { await client.close(); await Promise.allSettled(pumps); }
  }
});

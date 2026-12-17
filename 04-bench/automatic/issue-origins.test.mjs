import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { fixture, gamma } from "./choice-cases.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";
import { issueOrigins } from "../../compiler/bin/model/issue-origins.mjs";
import { issueOriginLines } from "../../compiler/bin/model/issue-origins-text.mjs";
import { printIssueCutoffs } from "../../compiler/bin/model/issue-text.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";

const gallery = `module Gallery
version 1
event { Update Print Preview }
type Offer { order_by: Instant, closes: Instant }
external Press {
  send render(name: String, timeout: Duration, safe_until: Instant)
    -> Done | Expired | TimedOut | UncertainCrash
}
states v1 { Ready(Offer) Working terminal Published terminal Closed }
machine Gallery(premium: Bool) uses Press {
  init() => enter Ready(Offer { order_by: now + 13ms, closes: now + 23ms })
  state Ready(q) {
    on Update => stay Ready(q)
    on Print => {
      if now < q.order_by {
        send Press.render("final", timeout: 5ms, safe_until: q.closes)
        enter Working
      } else { enter Closed }
    }
    on Preview => {
      if now < q.closes {
        send Press.render("draft", timeout: 5ms, safe_until: q.closes)
        enter Working
      } else { enter Closed }
    }
  }
  state Working {
    ignore Update
    ignore Print
    ignore Preview
    on Press.render::Done => enter Published
    on Press.render::{Expired | TimedOut | UncertainCrash} => enter Closed
  }
}`;
const renewed = gallery.replace("safe_until: q.closes","safe_until: now + 23ms");
const short = gallery.replace('"draft", timeout: 5ms, safe_until: q.closes','"draft", timeout: 5ms, safe_until: q.order_by');

async function check(t,source) {
  const {file,dir} = fixture(t,source);
  const {bindings,digest} = await compile(gamma,file);
  const machine = Object.values(bindings).find(m=>m?.step && m?.protocol);
  const r = await issueCutoffs(gamma,file,digest,dir);
  assert.equal(r.status,"analyzed",r.error ?? JSON.stringify(r.disagreement));
  assert.equal(r.origins.status,"analyzed",r.origins.error);
  const proof = r.origins.proof;
  const path = join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  const text = brief({status:"analyzed",files:[file],evidence:{
    current:{},currentExecutions:{status:"sampled"},currentCutoffs:r
  }});
  return {r,file,machine,text,rows:r.origins.rows};
}

// No model, inferred dates or solver inputs here. Delay the caller,
// then delay the real pump independently of the caller.
async function render(machine,event,queue,pump,premium=false) {
  let clock = 300;
  const calls = [];
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>clock});
  try {
    const runner = createRunner(machine,db,{execSend(c) {
      calls.push([clock,c.safeUntilMs]);
      return {tag:"Done"};
    }});
    runner.create("print",{premium});
    if (queue>304) {
      clock = 304;
      runner.dispatch("print",{kind:"Update"});
    }
    clock = queue;
    runner.dispatch("print",{kind:event});
    const dates = db.db.prepare("SELECT safe_until_ms FROM outbox ORDER BY attempt_id").all().map(x=>x.safe_until_ms);
    clock = pump;
    const {intentsExpired} = await runner.pump("print");
    return [dates,calls,intentsExpired];
  } finally { db.close(); }
}

test("same first example, different cutoff origins and real dispatch at equality",async t=>{
  const a = await check(t,gallery), b = await check(t,renewed), c = await check(t,short);
  const full = execFileSync(gamma,["review",a.file],{encoding:"utf8"});
  assert.match(full,/Press.render · no repeated queue in the explored model/);
  assert.doesNotMatch(full,/cutoff once/);
  assert.match(a.text,/23ms on Print, 23ms on Preview, both from init/);
  assert.match(b.text,/23ms on Print from queueing, 23ms on Preview from init/);
  assert.match(c.text,/23ms on Print, 13ms on Preview, both from init/);
  for (const x of [a,b,c]) {
    assert.match(x.text,/Print in Ready can queue Press.render only before init \+ 13ms/);
    assert.doesNotMatch(x.text,/cutoff 23ms, saved/);
    assert.deepEqual(await render(x.machine,"Print",300,301),[[323],[[301,323]],0]);
  }
  const lines=[];
  t.mock.method(console,"log",(...args)=>lines.push(args.join(" ")));
  printIssueCutoffs(a.r);
  printIssueCutoffs(b.r);
  assert.match(lines.join("\n"),/23ms on Print from queueing, 23ms on Preview from init/);
  assert.match(lines.join("\n"),/proved queued before its cutoff on fresh runs/);
  assert.deepEqual(await render(a.machine,"Print",309,323),[[323],[],1]);
  assert.deepEqual(await render(b.machine,"Print",309,323),[[332],[[323,332]],0]);
  assert.deepEqual(await render(c.machine,"Preview",310,313),[[313],[],1]);
  assert.deepEqual(await render(a.machine,"Preview",310,313),[[323],[[313,323]],0]);
});

test("the launching event can come well after init and a fresh cutoff can be immediate",async t=>{
  const delayed = gallery.replace("states v1 { Ready","states v1 { Empty Ready")
    .replace("init() => enter Ready",`init() => enter Empty
  state Empty {
    ignore Print
    ignore Preview
    on Update => enter Ready`).replace("  state Ready(q)","  }\n  state Ready(q)");
  const a = await check(t,delayed);
  assert.match(a.text,/both from Update \(Empty → Ready\)/);
  assert.deepEqual(await render(a.machine,"Print",309,323),[[327],[[323,327]],0]);
  const zero = await check(t,gallery.replace("safe_until: q.closes","safe_until: now"));
  assert.equal(zero.rows[0].cutoff.offsetMs,0);
  assert.deepEqual(await render(zero.machine,"Print",309,309),[[309],[],1]);
});

test("a re-entry can keep the old dates, and inclusive admission is a different bound",async t=>{
  const source = gallery.replace("stay Ready(q)","enter Ready(q)");
  const strict = await check(t,source);
  const tie = await check(t,source.replace("now < q.order_by","now <= q.order_by"));
  assert.equal(strict.rows[0].bound.comparison,"<");
  assert.match(tie.text,/only at or before init \+ 13ms/);
  assert.deepEqual(await render(strict.machine,"Print",313,315),[[],[],0]);
  assert.deepEqual(await render(tie.machine,"Print",313,315),[[323],[[315,323]],0]);
});

test("state changes, branch-dependent dates, opaque values and a second queue prevent a common claim",async t=>{
  const first = 'send Press.render("final", timeout: 5ms, safe_until: q.closes)';
  for (const [source,dates] of [
    [gallery.replace("stay Ready(q)","stay Ready(q with { closes: now + 23ms })"),[327]],
    [gallery.replace("stay Ready(q)","enter Ready(q with { closes: now + 23ms })"),[327]],
    [gallery.replace("closes: now + 23ms","closes: if premium { now + 13ms } else { now + 23ms }"),[313]],
    [gallery.replace("safe_until: q.closes",'safe_until: if "a" + "b" == "ab" { q.closes } else { now }'),[323]],
    [gallery.replace(first+"\n        enter Working",first+"\n        if premium { "+
      first.replace("q.closes","now + 23ms")+" enter Working } else { enter Working }"),[323,332]],
  ]) {
    const result = await check(t,source);
    assert.equal(result.rows[0].cutoff,undefined);
    assert.deepEqual(issueOriginLines(result.r),[]);
    assert.match(result.text,/SQLite example · Print queued Press.render at/);
    assert.deepEqual((await render(result.machine,"Print",309,310,true))[0],dates);
  }
});

test("a foreign proof, unknown answer or contradictory recorded clock cannot support a headline",async t=>{
  const {r,file} = await check(t,gallery);
  const plan = inductionPlan(gamma,file);
  assert.equal(issueOrigins({...plan,digest:"other"},r),undefined);
  const incomplete = issueOrigins({...plan,gaps:["missing branch"]},r);
  assert.equal(incomplete.status,"unverified");
  assert.deepEqual(issueOriginLines({...r,origins:incomplete}),[]);
  for (const change of [
    x=>x.origins.digest="other",
    x=>x.origins.proof.expected[x.origins.rows[0].cutoff.check]="unknown",
    x=>delete x.origins.proof,
    x=>x.origins.rows[0].cutoff.offsetMs++,
    x=>x.origins.rows[0].cutoff.sources[0]={from:"Ready",event:"Update"},
  ]) {
    const copy = structuredClone(r);
    change(copy);
    assert.deepEqual(issueOriginLines(copy),[]);
  }
  r.sends[0].relations[0].examples.before.openedAtMs++;
  assert.equal(issueOrigins(plan,r).status,"disagreement");
});

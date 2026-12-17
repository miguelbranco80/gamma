import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { variationSearch } from "../../compiler/bin/model/exchange-variations.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payout = stripped("04-bench/exp2-payout/payout.gamma");
const pi = stripped("04-bench/exp7-pi/proposal.gamma");
const payment = "Bank.bank_payout";

function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-variation-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"entry.gamma");
  writeFileSync(file,source);
  if (source===payout) writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  return {dir,file};
}

// Re-run each proposed history without the search, simulator or scripted
// runner. Check occurrence, state, actual claims, timer and first appearance
// of the final command in the store, including any intervening calls.
function confirm(machine,row,side) {
  let now = 0;
  const id = "sample", calls = new Map();
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>now});
  try {
    const saved = db.db.prepare("SELECT status,payload_json FROM outbox WHERE instance_id=? AND attempt_id=?");
    function claim() {
      for (const c of db.claimPendingOutbox(id,now,machine.protocol.command)) {
        assert.ok(!calls.has(c.attemptId));
        calls.set(c.attemptId,{...c,atMs:now});
      }
    }
    for (const [i,{init,event,atMs}] of side.inputs.entries()) {
      if (init) { db.createInstance(machine,id,init); continue; }
      if (event.attemptId) claim();
      if (i===side.inputs.length-1) assert.equal(saved.get(id,side.write.attemptId),undefined);
      now = atMs;
      const state = db.getState(id).state.tag;
      assert.ok(Object.hasOwn(machine.source.states[state].on,event.kind));
      if (i===side.anchor) {
        assert.equal(state,row.receivedIn);
        assert.deepEqual(event,side.answer);
        assert.deepEqual(calls.get(event.attemptId),side.request);
      }
      if (event.timerId) {
        const [due] = db.findDueTimers(id,now);
        assert.deepEqual([event.kind,event.timerId,event.payload.at],[due.name,due.timerId,due.dueAtMs]);
      } else if (event.attemptId) {
        const c = calls.get(event.attemptId);
        assert.deepEqual([event.kind.split("::")[0],event.claimGen],[c.kind,c.claimGen]);
        if (event.kind.endsWith("::TimedOut")) assert.equal(now,c.atMs+c.timeoutMs);
        else assert.ok(now < c.atMs+c.timeoutMs);
      }
      const step = db.dispatchEvent(machine,id,event);
      assert.ok(step.accepted && !step.duplicate && !step.deferred);
      if (i===side.anchor && row.source==="caller") {
        assert.equal(step.state.tag,state);
        assert.match(JSON.stringify(step.emits),/approval_invalid/);
        assert.equal(saved.get(id,side.write.attemptId),undefined);
      }
    }
    claim();
    const all = [side.write,side.request,...side.others].filter(Boolean);
    assert.equal(all.length,calls.size);
    for (const c of all) {
      assert.deepEqual(calls.get(c.attemptId),c);
      const found = saved.get(id,c.attemptId);
      assert.equal(found.status,c===side.write ? "Dispatched" : "Settled");
      assert.deepEqual(JSON.parse(found.payload_json),c.payload);
    }
  } finally { db.close(); }
}

function check(machine,row,from,changed) {
  const pair = row.pairs.find(p=>p.from===from);
  assert.deepEqual(pair.changed,changed);
  for (const k of changed) {
    const f = row.fields.find(f=>f.name===k);
    assert.equal(f.status,"varies");
    assert.equal(row.pairs[f.pair],pair);
  }
  const {before:a,after:b} = pair;
  assert.equal(a.anchor,b.anchor);
  assert.deepEqual(a.answer,b.answer);
  assert.deepEqual(a.request,b.request);
  for (const side of [a,b]) confirm(machine,row,side);
  return pair;
}

test("two valid later approvals can differ after the same handled refusal, check or lookup",async t=>{
  const {dir,file} = fixture(t,payout);
  const result = invoke(dir,gamma,["review",file,"--json"]);
  assert.equal(result.status,0,result.stderr);
  const {currentExchanges:r,currentExecutions} = JSON.parse(result.stdout).evidence;
  assert.equal(r.status,"analyzed",r.error);
  const p = await program(gamma,file), {machine} = p;
  const independent = variationSearch(p,r.bounds);
  const find = (event,later=true) => r.rows.find(row=>row.event===event && row.operation===payment && row.later===later);
  const changed = ["token.approver","token.epoch"];
  const broad = check(machine,find("Approve"),"repeatedCaller",["key",...changed,"token.req"]);
  for (const side of [broad.before,broad.after]) {
    assert.deepEqual(side.inputs.slice(side.anchor).map(s=>s.event.kind),["Approve","Approve"]);
    assert.notDeepEqual(side.answer,side.inputs.at(-1).event);
  }
  assert.notEqual(broad.before.write.payload.key,broad.after.write.payload.key);
  const messages = exchangeMessages(r,r.rows.length).join("\n");
  assert.match(messages,/Both runs received the same Approve input and queued no request\. A later Approve differed across runs/);
  assert.match(messages,/Approve input before Bank\.bank_lookup::NotFound differed across runs/);
  const direct = find("Approve",false);
  assert.equal(direct.scope,"same-decision");
  assert.ok(!direct.fields.some(f=>f.name!=="amount" && f.status==="varies"));
  for (const pair of direct.pairs) for (const side of [pair.before,pair.after])
    assert.equal(side.anchor,side.inputs.length-1);
  for (const event of ["Checks.run_budget::Pass","Checks.run_compliance::Pass","Bank.bank_lookup::NotFound"]) {
    const row = find(event);
    const from = event.endsWith("::NotFound") ? "inputVariation" : undefined;
    const {before:a,after:b,queryDigest} = check(machine,row,from,changed);
    // Both check replies now get a solved pair before variation runs.
    // Require the original independent search too, from just one side.
    if (!from) {
      assert.ok(queryDigest);
      let extra;
      await independent.run({row},a,(x,y)=>{
        const first = x.write.payload.token, second = y.write.payload.token;
        return first.approver!==second.approver && first.epoch!==second.epoch;
      },(before,after,q)=>{extra={before,after,...q};return true;});
      assert.equal(extra.from,"inputVariation");
      assert.deepEqual(extra.before.inputs[0],extra.after.inputs[0]);
      assert.deepEqual(extra.before.answer,extra.after.answer);
      for (const side of [extra.before,extra.after]) confirm(machine,row,side);
    }
    assert.deepEqual(a.inputs[0],b.inputs[0]);
    assert.notEqual(a.write.payload.token.approver,b.write.payload.token.approver);
    assert.notEqual(a.write.payload.token.epoch,b.write.payload.token.epoch);
    assert.equal(a.write.payload.key,b.write.payload.key);
    if (event.endsWith("::NotFound")) for (const s of [a,b])
      assert.deepEqual(s.others.find(c=>c.kind===payment).payload,s.write.payload);
  }
  const {explored,bounds} = r.variations;
  assert.equal(independent.summary().explored.pairs,2);
  assert.equal(explored.pairs+independent.summary().explored.pairs,4);
  assert.equal(explored.replays+independent.summary().explored.replays,8);
  for (const k of ["probes","decisions","replays"]) assert.ok(explored[k]<=bounds[k]);

  // If refusal closes the workflow, the suffix witness disappears.
  writeFileSync(file,payout.replace("stay WaitingApproval(w)","enter Rejected(why)"));
  const samples = currentExecutions.authorityPairs.pairs;
  const closed = await exchanges(gamma,file,undefined,undefined,{samples});
  assert.equal(closed.status,"analyzed",closed.error);
  const caller = closed.rows.find(row=>row.event==="Approve" && row.operation===payment && row.later);
  assert.ok(!caller.fields.some(f=>f.name!=="amount" && f.status==="varies"));
  assert.ok(!caller.pairs.some(p=>p.from==="repeatedCaller"));
});

test("an earlier saved answer leaves the reviewed text open to change, the actual reviewed pair stays fixed",async t=>{
  const {file} = fixture(t,pi);
  const r = await exchanges(gamma,file);
  assert.equal(r.status,"analyzed",r.error);
  const {machine} = await program(gamma,file);
  const find = event => r.rows.find(row=>row.event===event && row.operation==="Tools.finish");
  const pair = check(machine,find("Tools.begin::Saved"),"inputVariation",["text"]);
  assert.match(exchangeMessages(r).join("\n"),/Tools\.review::Checked input after Tools\.begin::Saved differed/);
  assert.deepEqual(pair.alsoChanged,["input schedule"]);
  assert.notEqual(pair.before.write.payload.text,pair.after.write.payload.text);
  assert.equal(pair.before.write.payload.id,pair.after.write.payload.id);
  assert.ok(!find("Tools.review::Checked").fields.some(f=>f.status==="varies"));
  writeFileSync(file,pi.replace('items.first + "," + items.second','"fixed"'));
  const fixed = await exchanges(gamma,file);
  assert.equal(fixed.status,"analyzed",fixed.error);
  assert.equal(fixed.variations.explored.pairs,0);
});

test("changing an intervening adapter request invalidates a new witness",async t=>{
  // Make the middle request a read so it is not itself the target of
  // an earlier exchange, and first fail on the new variation path.
  const source = pi.replace("send review(","send readonly review(")
    .replace("Checked(Pair) | TimedOut | UncertainCrash","Checked(Pair) | TimedOut")
    .replace("review::{TimedOut | UncertainCrash}","review::TimedOut");
  const {file} = fixture(t,source);
  const store = SqliteGammaStore.prototype, claim = store.claimPendingOutbox;
  let changed = 0;
  t.mock.method(store,"claimPendingOutbox",function(...args) {
    const calls = claim.apply(this,args);
    for (const c of calls) if (c.kind==="Tools.review") {
      c.timeoutMs++;
      changed++;
    }
    return calls;
  });
  const r = await exchanges(gamma,file);
  assert.ok(changed);
  assert.equal(r.status,"unverified");
  assert.match(r.error,/Different intervening adapter request/);
});

// Change just the solver answer for the selected text implication.
// Keep every search query, candidate and SQLite execution real.
test("a claimed implication cannot hide an actual same-start variation",async t=>{
  const {dir,file} = fixture(t,pi), path = process.env.PATH;
  const clean = await exchanges(gamma,file);
  const find = r => r.rows.find(row=>row.event==="Tools.begin::Saved" && row.operation==="Tools.finish");
  const row = find(clean);
  const answer = row.check + 1 + row.fields.findIndex(f=>f.name==="text");
  assert.equal(clean.proof.expected[answer],"sat");
  const expected = clean.proof.expected.with(answer,"unsat");
  writeFileSync(join(dir,"z3"),`#!/usr/bin/env node
const input = require("node:fs").readFileSync(0);
const digest = require("node:crypto").createHash("sha256").update(input).digest("hex");
if (digest === "${clean.proof.digest}") console.log(${JSON.stringify(expected.join("\n"))});
else {
  process.env.PATH = process.env.PATH.slice(process.env.PATH.indexOf(require("node:path").delimiter)+1);
  const r = require("node:child_process").spawnSync("z3",process.argv.slice(2),{input,stdio:["pipe",1,2]});
  process.exitCode = r.status;
}
`,{mode:0o755});
  try {
    process.env.PATH = dir + delimiter + path;
    const wrong = await exchanges(gamma,file);
    assert.equal(wrong.status,"disagreement",wrong.error);
    const text = find(wrong).fields.find(f=>f.name==="text");
    assert.equal(text.status,"disagreement");
    assert.equal(find(wrong).pairs[text.pair].from,"inputVariation");
  } finally { process.env.PATH = path; }
});

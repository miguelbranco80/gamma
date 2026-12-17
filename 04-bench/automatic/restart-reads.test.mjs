import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { decision } from "../../compiler/bin/model/guided-replay.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { restartReads } from "../../compiler/bin/model/restart-reads.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const poll = "{ send Tower.wind(timeout: 1s) enter Listening }";
const source = `module Airfield
version 1
external Tower { send readonly wind(timeout: Duration) -> Clear | TimedOut }
event { Refresh }
states v1 { Listening terminal Landed terminal Missed }
machine Airfield uses Tower {
  init() => ${poll}
  state Listening {
    on Refresh => ${poll}
    on Tower.wind::Clear => enter Landed
    on Tower.wind::TimedOut => enter Missed
  }
}`;

function write(t,src) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-live-read-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"air.gamma");
  writeFileSync(file,src);
  return {file,dir};
}

function reviewed(t,src) {
  const {file,dir} = write(t,src);
  const result = invoke(dir,bin,["review",file,"--brief","--out","inspect"]);
  assert.equal(result.status,0,result.stderr+result.stdout);
  const {evidence:e} = JSON.parse(readFileSync(join(dir,"inspect/report.json")));
  assert.equal(e.currentExecutions.status,"sampled");
  return {file,rows:e.currentExecutions.restartReads?.rows,text:result.stdout};
}

// Independent clock and order. Hold all answers until after two calls,
// then deliver #2 before #1, still a long time before either timeout.
async function real(file,replace) {
  const {bindings:{airfieldMachine:m}} = await compile(bin,file);
  let now = 4000;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"tower",nowMs:()=>now});
  try {
    const replies = new Map();
    const runner = createRunner(m,db,{
      execEmit() {},
      execSend(c) { return new Promise(resolve=>replies.set(c.attemptId,resolve)); }
    });
    runner.create("jet",{});
    const held = [runner.pump("jet")];
    for (const at of [4150,4450]) {
      now = at;
      runner.dispatch("jet",{kind:"Refresh",eventId:"r"+now});
      held.push(runner.pump("jet"));
    }
    assert.deepEqual([...replies.keys()],replace?[1,2,3]:[1]);
    const state = ()=>JSON.parse(db.db.prepare("SELECT state_json FROM envelopes").get().state_json).tag;
    now = 4670;
    if (replace) for (const old of [2,1]) {
      replies.get(old)({tag:"Clear"});
      await held[old-1];
      assert.equal(state(),"Listening");
    }
    replies.get(replace?3:1)({tag:"Clear"});
    await Promise.all(held);
    assert.equal(state(),"Landed");
  } finally { db.close(); }
}

test("the same operation and state can replace a live attempt or keep it",async t=>{
  const a = reviewed(t,source);
  const [row] = a.rows;
  assert.equal(row.law.routes,1);
  assert.deepEqual(row.rounds.map(r=>[r.before[0],r.after[0],r.late[0].attemptId]),[[1,2,1],[2,3,2],[3,4,3]]);
  assert.equal(row.current.event.attemptId,4);
  assert.match(a.text,/Every committed Refresh in Listening .*Tower.wind/);
  assert.match(a.text,/3 on-time replies to retired requests had no effect. The latest Clear reached Landed/);
  const b = reviewed(t,source.replace("Refresh => "+poll,"Refresh => stay Listening"));
  assert.equal(b.rows[0].law.change,"kept");
  assert.match(b.text,/Every committed Refresh in Listening leaves live requests in place/);
  assert.deepEqual(b.rows[0].calls.map(c=>c.attemptId),[1]);
  assert.match(b.text,/kept Tower.wind in flight. The original Clear reached Landed/);
  assert.doesNotMatch(b.text,/retires|latest/);
  await real(a.file,true);
  await real(b.file,false);
});

test("a mixed handler can have repeated replacements without an all-routes guarantee",t=>{
  const a = reviewed(t,source.replace("Refresh => "+poll,
    "Refresh => { if now < 50ms "+poll+" else { stay Listening } }"));
  const [row] = a.rows;
  assert.equal(row.change,"replaced");
  assert.equal(row.law,undefined);
  assert.doesNotMatch(a.text,/Every committed/);
});

async function search(file,init,events) {
  const p = await program(bin,file);
  const seed = {atMs:0,init}, checker = restartReads(p);
  const before = decision(p,undefined,seed).frame;
  for (const event of events) {
    const next = {atMs:0,event};
    checker.observe(before,decision(p,before,next).frame,[seed,next]);
  }
  return checker.check(bin,file);
}

test("revising the print job retires both quotes, setting its budget keeps them",async()=>{
  const file = resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma");
  const run = {artwork:"Snow",copies:14};
  const result = await search(file,{order:"Tea",due:5_000,run,budget:20},[
    {kind:"Revise",payload:{run:{...run,copies:44}}},{kind:"SetBudget",payload:{cents:90}}
  ]);
  assert.equal(result.status,"sampled");
  const [revise,budget] = result.rows;
  assert.deepEqual(revise.operations,["Press.quote.pier","Press.quote.hill"]);
  assert.deepEqual(revise.rounds.flatMap(r=>r.late.map(e=>e.attemptId)),[1,2,3,4,5,6]);
  assert.deepEqual(revise.calls.map(c=>c.payload.run.copies),[14,14,44,44,44,44]);
  assert.equal(revise.law.routes,1);
  assert.equal(budget.change,"kept");
  assert.deepEqual(budget.calls.map(c=>c.attemptId),[1,2]);
});

test("even silent revision drift on a late answer is a disagreement",async t=>{
  const {file} = write(t,source);
  const proto = SqliteGammaStore.prototype;
  const original = proto.dispatchEvent;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const r = original.apply(this,args);
    const event = args.find(x=>x?.kind==="Tower.wind::Clear");
    if (event?.attemptId===1) this.db.prepare("UPDATE envelopes SET ver=ver+1").run();
    return r;
  });
  const result = await search(file,{},[{kind:"Refresh"}]);
  assert.equal(result.status,"disagreement");
  assert.match(result.disagreement.reason,/retired read changed SQLite/);
});

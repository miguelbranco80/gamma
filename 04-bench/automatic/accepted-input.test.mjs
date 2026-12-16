import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const cards = `module Cards
version 1

fn choose(route: String, part: String, label: String) -> Result<String, String> {
  let expected = "card:" + route + ":" + part
  if label == expected { Ok(route) } else { Err("another card") }
}
event { Confirm { label: String, part: String } }
external Shelf {
  send put(route: String, timeout: Duration) -> Kept | TimedOut | UncertainCrash
}
states v1 { Reading Writing terminal Done }
machine Cards(route: String, extra: String) uses Shelf {
  init() => enter Reading
  state Reading {
    on Confirm(c) =>
      match choose(route, c.part, c.label) {
        Ok(found) => { send Shelf.put(route, timeout: 1s) enter Writing }
        Err(message) => enter Done
      }
  }
  state Writing {
    ignore Confirm
    on Shelf.put::{Kept | TimedOut | UncertainCrash} => enter Done
  }
}`;

async function run(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-card-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"cards.gamma");
  writeFileSync(file,source);
  // Supply two known inputs to test the formula independently of search.
  // The guard must run in both SQLite executions before a pair counts.
  const events = [{atMs:0,event:{kind:"Confirm",payload:{label:"card:a:b:c",part:"b:c"}}}];
  const pair = {operation:"Shelf.put",writeAttemptId:1,events,
    before:{init:{route:"a",extra:"b:c"},events},
    after:{init:{route:"a:b",extra:"c"},events}};
  const r = await exchanges(gamma,file,undefined,dir,{samples:[pair]});
  assert.equal(r?.status,"analyzed",r?.error);
  const row = r.rows[0];
  const proof = readFileSync(join(dir,"exchanges.smt2"),"utf8");
  assert.equal(hash(proof), r.proof.digest);
  function check(input) {
    const z = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000});
    assert.equal(z.status,0,z.stderr);
    return z.stdout.trim().split(/\r?\n/);
  }
  assert.deepEqual(check(proof),r.proof.expected);
  const {bindings:{cardsMachine:m}} = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"card",nowMs:()=>0});
  t.after(()=>db.close());
  const put = (route,extra,part,label) => {
    const id = JSON.stringify([route,extra,part,label]);
    db.createInstance(m,id,{route,extra});
    assert.ok(db.dispatchEvent(m,id,{kind:"Confirm",payload:{label,part}}).accepted);
    const calls = db.claimPendingOutbox(id,0,m.protocol.command);
    assert.ok(calls.length <= 1);
    return calls[0]?.payload.route;
  };
  return {row,proof,check,put};
}

test("a matching suffix recovers the route only on a successful write",async t=>{
  const { row,proof,check,put } = await run(t,cards);
  assert.equal(row.fields[0].status,"determined");
  assert.deepEqual(row.startChecks.equal,["start.route"]);
  const index = row.startChecks.query + row.startChecks.fields.indexOf("start.route");
  assert.equal(check(proof)[index],"unsat");
  // The negative needs both cancellation directions. The original
  // scalar comparison alone admits two arbitrary readings of the join.
  for (const name of ["beforeSuffix","afterPrefix"]) {
    const weaker = proof.split("\n").filter(s=>!s.includes(name)).join("\n");
    assert.equal(check(weaker)[index],"sat",name);
  }
  for (const owner of ["","a","a:b","é","🔖"]) for (const part of ["","b:c","🔖"]) {
    const label = "card:"+owner+":"+part;
    assert.equal(put(owner,"unused",part,label),owner);
    assert.equal(put(owner+"!","unused",part,label),undefined);
  }
});

test("a delimiter does not identify a route if the other component is unknown",async t=>{
  const {row,put} = await run(t,cards.replace("choose(route, c.part,","choose(route, extra,"));
  assert.deepEqual(row.startChecks.equal,[]);
  assert.equal(row.fields[0].status,"varies");
  assert.equal(put("a","b:c","b:c","card:a:b:c"),"a");
  assert.equal(put("a:b","c","b:c","card:a:b:c"),"a:b");
});

test("an alternate acceptance path must also imply the equality",async t=>{
  const {row} = await run(t,cards.replace("label == expected","label == expected || part == \"b:c\""));
  assert.equal(row.fields[0].status,"varies");
  assert.deepEqual(row.startChecks.equal,[]);
});

test("the two remaining key qualifications describe different fresh service requests",async t=>{
  const { stripped } = await import("./bare.mjs");
  const cases = [
    ["compiler/starter/main.gamma","Desk.check","Ready","Desk.issue",{parcel:"P"}],
    ["04-bench/exp6-first-use/rooms/main.gamma","Calendar.check","Known","Calendar.claim",
      {room:"North",slot:"10",customer:"C"}],
  ];
  const dir = mkdtempSync(join(tmpdir(),"gamma-order-key-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const [path,read,answer,write,fields] of cases) {
    const file = join(dir,write+".gamma");
    writeFileSync(file,stripped(path));
    const report = await exchanges(gamma,file);
    const r = report.rows.find(r=>r.event===read+"::"+answer && r.operation===write);
    assert.equal(r.fields.find(f=>f.name==="key").determinedBy,"sameKey");
    const {bindings} = await compile(gamma,file);
    const [m] = Object.values(bindings).filter(b=>b?.protocol && b.step);
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"fresh",nowMs:()=>0});
    t.after(()=>db.close());
    function step(operation) {
      const claim = () => db.claimPendingOutbox(operation,0,m.protocol.command)[0];
      db.createInstance(m,operation,{operation,...fields});
      const c = claim();
      assert.equal(c.kind,read);
      assert.ok(db.dispatchEvent(m,operation,{
        kind:read+"::"+answer,attemptId:c.attemptId,claimGen:c.claimGen,
      }).accepted);
      const w = claim();
      assert.equal(w.kind,write);
      assert.equal(w.payload.key,operation);
      return {read:c.payload,write:w.payload};
    }
    const left = step('["scope","1"]'), right = step('["scope","2"]');
    assert.deepEqual(left.read,right.read);
    assert.notEqual(left.write.key,right.write.key);
  }
});

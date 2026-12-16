// Optional independent finite audit. From the repository root with Node
// 24 and Z3 on PATH, run npm run build:compiler and then
//   node 04-bench/automatic/exchange-audit.mjs
//
// Drive the generated program and public SQLite store directly, with no
// symbolic path generator, decision simulator or scripted runner. Claim
// outstanding commands at each step and inject hypothetical replies by
// attempt. Group by the actual earlier request and answer including the
// handling state. Check each reported implication and find a concrete
// difference for each reported variation in the enumerated domain.
//
// All clocks stay at zero. Enumerate prices and taxes 1..4, both flags,
// two subjects, two replies and up to two adjustments on the schedules
// below. These tests exercise remote answers and fresh stores. They do
// not cover clocks, restart, upgrades, recipient behavior or caller rows.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { quote, stays } from "./exchange-cases.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const permits = readFileSync(join(import.meta.dirname, "permits.gamma"), "utf8");
const prices = [1,2,3,4], replies = ["yes","other"];
const change = text => stays.replace("stay Checking(old)",text);
const cases = {
  quote,
  fixed: quote.replace("price * 2","(price + tax) * 2"),
  distributed: quote.replace("price * 2","price * 2 + tax * 2"),
  branches: quote.replace("tax: Positive","tax: Positive, first: Bool")
    .replace("{ send Desk.buy(price * 2, grant, timeout: 1s) enter Paying }",
      "if first { send Desk.buy(1, grant, timeout: 1s) enter Paying } else { send Desk.buy(2, grant, timeout: 1s) enter Paying }"),
  stays,
  mutable: change("stay Checking(a.price)"),
  simultaneous: change("{ send Desk.quote(a.price, timeout: 1s) stay Checking(old) }"),
  replace: change("{ send Desk.quote(a.price + 2, timeout: 1s) enter Checking(a.price) }"),
  offset: change("{ send Desk.quote(a.price, timeout: 1s) enter Checking(a.price) }"),
  first: permits.replace("choose(first, second)","first.grant_id"),
  second: permits.replace("choose(first, second)","second.grant_id"),
};

const answer = (op, attemptId, payload) => ({ kind: "Desk." + op + "::Approved", attemptId, claimGen: 1, payload });
function enumerate(name, run) {
  if (name === "first" || name === "second") {
    const ids = ["one","two"];
    for (const original of ids) for (const alternate of ids)
      for (const a of replies) for (const b of replies)
        run({ original, alternate },[answer("check",1,{grantId:a}),answer("check",2,{grantId:b})]);
    return;
  }
  if (["stays","mutable","simultaneous","replace","offset"].includes(name)) {
    const submit = price => ({ kind:"Submit", payload:{ price } });
    const adjust = price => ({ kind:"Adjust", payload:{ price } });
    for (const price of prices) for (const x of prices) for (const reply of replies) {
      const histories = [
        [submit(price)], [submit(price),adjust(x)], [adjust(x),submit(price)], [submit(price),adjust(x),submit(price)],
        ...prices.map(y => [submit(price),adjust(x),adjust(y)]),
      ];
      for (const history of histories) {
        const attempts = ["stays","mutable"].includes(name) ? 1 : 1 + history.filter(e => e.kind === "Adjust").length;
        for (let i = 1; i <= attempts; i++) run({ id:"demo" },[...history,answer("quote",i,reply)]);
      }
    }
    return;
  }
  for (const price of prices) for (const tax of prices) for (const reply of replies)
    for (const first of name === "branches" ? [true,false] : [undefined])
      run({ price,tax,...(first === undefined ? {} : { first }) },[answer("quote",1,reply)]);
}

const counts = { starts:0, stale:0, writes:0, fields:0, claims:0, varying:0, comparisons:0 };
function observe(store, machine, report, groups, init, events) {
  const id = "example" + (++counts.starts), calls = [], accepted = [];
  const collect = () => calls.push(...store.claimPendingOutbox(id,0,machine.protocol.command));
  store.createInstance(machine,id,init);
  collect();
  for (const event of events) {
    const state = store.getState(id).state.tag;
    const response = store.dispatchEvent(machine,id,event);
    if (!response.accepted) {
      assert.ok(response.duplicate);
      assert.ok(event.attemptId);
      counts.stale++;
      return;
    }
    if (event.attemptId) {
      const request = calls.find(c => c.attemptId === event.attemptId);
      assert.equal(request.kind + "::Approved",event.kind);
      assert.equal(request.claimGen,event.claimGen);
      accepted.push({ event:event.kind, state, request:request.payload, answer:event.payload });
    }
    collect();
  }
  const write = calls.at(-1);
  assert.ok(["Desk.buy","Desk.pay"].includes(write.kind));
  counts.writes++;
  for (const occurrence of accepted) {
    const row = report.rows.find(r => r.event === occurrence.event && r.receivedIn === occurrence.state &&
      r.operation === write.kind);
    assert.ok(row);
    assert.equal(row.fields.length,2);
    for (const field of row.fields) {
      const key = [row.event,row.receivedIn,row.operation,field.name].join(" ");
      if (!groups.has(key)) groups.set(key,{ field, exchange:new Map(), sameStart:new Map() });
      const g = groups.get(key);
      for (const [map,label] of [[g.exchange,occurrence],[g.sameStart,[occurrence,init]]]) {
        const token = JSON.stringify(label);
        if (!map.has(token)) map.set(token,new Set());
        assert.ok(Object.hasOwn(write.payload,field.name));
        map.get(token).add(write.payload[field.name]);
      }
      counts.fields++;
    }
  }
}

const differs = map => [...map.values()].some(values => values.size > 1);
const dir = mkdtempSync(join(tmpdir(),"gamma-exchange-audit-"));
try {
  for (const [name,text] of Object.entries(cases)) {
    const file = join(dir,name + ".gamma");
    writeFileSync(file,text);
    const { bindings,digest } = await compile(gamma,file);
    const report = await exchanges(gamma,file,digest,undefined);
    assert.equal(report.status,"analyzed",report.error);
    const machine = bindings.quoteMachine ?? bindings.dispatchMachine;
    const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"boot", nowMs:() => 0 });
    const groups = new Map();
    try { enumerate(name,(init,events) => observe(store,machine,report,groups,init,events)); }
    finally { store.close(); }
    for (const [key,g] of groups) {
      const varied = differs(g.exchange);
      if (g.field.determinedBy === "exchange") assert.equal(varied,false,key);
      if (g.field.determinedBy === "sameStart") assert.equal(differs(g.sameStart),false,key);
      if (g.field.status === "varies") assert.equal(varied,true,key);
      if (g.field.determinedBy) counts.claims++;
      if (varied) counts.varying++;
      counts.comparisons++;
    }
  }
} finally { rmSync(dir,{ recursive:true, force:true }); }

assert.equal(counts.starts,2528);
assert.equal(counts.stale,704);
assert.equal(counts.writes,1824);
assert.equal(counts.fields,3712);
assert.equal(counts.comparisons,26);
assert.equal(counts.varying,9);
assert.ok(counts.claims >= 21);
console.log(Object.keys(cases).length,"programs matched the finite audit",counts);

// A probe is a read. We want to know whether its text and the answer
// suffice to reconstruct a later write. Exercise the wire representation
// independently of the term extractor and the symbolic path generator.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const field = (row,name) => row.fields.find(f => f.name === name);
const code = `module Card
version 1
type Reply { first: String, last: String }
fn display(r: Reply) -> String { r.first + " " + r.last }
external Desk {
  send readonly probe(key: String, timeout: Duration) -> Seen(Reply) | TimedOut
  send file(user_id: String, label: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
event { Confirm }
states v1 { Checking Holding(Reply) Writing terminal End }
machine Card(owner: String, hint: String) uses Desk {
  init() => { send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking }
  state Checking {
    ignore Confirm
    on Desk.probe::Seen(reply) => enter Holding(reply)
    on Desk.probe::TimedOut => enter End
  }
  state Holding(data) {
    on Confirm => { send Desk.file(owner, display(data), timeout: 3s) enter Writing }
  }
  state Writing {
    ignore Confirm
    on Desk.file::{Ok | TimedOut | UncertainCrash} => enter End
  }
}`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-exchange-terms-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return async source => {
    const file = join(dir, "sample.gamma");
    writeFileSync(file,source);
    const r = await exchanges(gamma,file);
    assert.equal(r?.status, "analyzed", r?.error);
    const { bindings } = await compile(gamma,file);
    const [machine] = Object.values(bindings).filter(b => b?.protocol && b.step);
    return { rows:r.rows, machine };
  };
}

function book(t,machine) {
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"book",nowMs:()=>0});
  t.after(()=>store.close());
  let id = 0;
  return (owner,hint,reply,again) => {
    const instance = String(++id);
    const claim = () => {
      const calls = store.claimPendingOutbox(instance,0,machine.protocol.command);
      assert.equal(calls.length,1);
      return calls[0];
    };
    const dispatch = event => assert.ok(store.dispatchEvent(machine,instance,event).accepted);
    const receive = (call,payload) => dispatch({kind:call.kind+"::Seen",attemptId:call.attemptId,claimGen:call.claimGen,payload});
    store.createInstance(machine,instance,{owner,hint});
    const call = claim();
    receive(call,reply);
    if (again) {
      dispatch({kind:"Refresh"});
      receive(claim(),again);
    }
    dispatch({kind:"Confirm"});
    const answer = claim();
    assert.equal(answer.kind,"Desk.file");
    return { key: JSON.stringify([call.payload,reply]), payload:answer.payload };
  };
}

test("a repeated immutable part and a single saved answer identify the two later fields", async t => {
  const sample = fixture(t);
  const values = ["","a","a:b","c","b:c","a:","📌","Ω"];
  for (const [source,unique] of [[code,true],[code.replace('":" + owner','":" + hint'),false]]) {
    const { machine,rows:[r] } = await sample(source);
    const user = field(r,"user_id"), label = field(r,"label");
    assert.equal(label.determinedBy,"exchange");
    assert.equal(label.derivation.occurrence,"only-handler-occurrence");
    if (unique) {
      assert.equal(user.determinedBy,"exchange");
      assert.equal(user.derivation.requestFields[0].name,"Desk.probe.key");
      assert.ok(user.derivation.requestFields[0].joined);
    } else assert.notEqual(user.determinedBy,"exchange");
    const groups = new Map(), run = book(t,machine);
    for (const owner of values) for (const hint of values) for (const first of values) {
      const {key,payload} = run(owner,hint,{first,last:"Z"});
      assert.deepEqual(payload,{userId:owner,label:first+" Z"});
      if (!groups.has(key)) groups.set(key,new Set());
      groups.get(key).add(payload.userId);
    }
    assert.equal([...groups.values()].every(set => set.size===1),unique);
  }
});

test("another occurrence of the same reply can replace the saved answer",async t=>{
  const { machine,rows:[r] } = await fixture(t)(code.replace("event { Confirm }","event { Confirm Refresh }")
    .replaceAll("ignore Confirm","ignore Confirm, Refresh")
    .replace("on Confirm =>",`on Refresh => { send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking }
    on Confirm =>`));
  assert.equal(field(r,"label").determinedBy,undefined);
  const run = book(t,machine), original = {first:"one",last:"A"};
  const a = run("x","y",original), b = run("x","y",original,{...original,first:"two"});
  assert.equal(a.key,b.key);
  assert.notEqual(a.payload.label,b.payload.label);
});

test("the second possible constructor of a request can erase the dependency",async t=>{
  const source = code.replace('send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking',
    `if hint == "other" { send Desk.probe("unused", timeout: 3s) enter Checking }
    else { send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking }`);
  const {machine,rows:[r]} = await fixture(t)(source);
  assert.notEqual(field(r,"user_id").determinedBy,"exchange");
  const run = book(t,machine), reply = { first:"a",last:"b" };
  const a = run("one","other",reply), b = run("two","other",reply);
  assert.equal(a.key,b.key);
  assert.notEqual(a.payload.userId,b.payload.userId);
});

test("a handled approval can be refused. A direct write uses that very payload",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"gamma-exchange-approval-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ["approval","payout"]) {
    const file = name+".gamma";
    writeFileSync(join(dir,file),stripped("04-bench/exp2-payout/"+file));
  }
  // The public review supplies legal inputs discovered through its
  // independent runtime guard probes, including a valid signature.
  const review = invoke(dir,gamma,["review","payout.gamma","--json"]);
  assert.equal(review.status,0,review.stderr);
  const r = JSON.parse(review.stdout).evidence.currentExchanges;
  assert.equal(r.status,"analyzed",r.error);
  const payouts = r.rows.filter(x=>x.operation==="Bank.bank_payout");
  const direct = payouts.find(x=>x.event==="Approve" && !x.later);
  const any = payouts.find(x=>x.event==="Approve" && x.later);
  for (const name of ["token.approver","token.epoch"]) {
    assert.equal(field(direct,name).derivation.occurrence,"same-decision");
    assert.equal(field(direct,name).derivation.alsoScalar,true);
    assert.equal(field(direct,name).determinedBy,"exchange");
    assert.equal(field(any,name).status,"varies");
    assert.equal(field(any,name).determinedBy,undefined);
  }
  assert.deepEqual(direct.startChecks.equal,["start.req"]);
  for (const name of ["key","token.req"]) {
    assert.equal(field(direct,name).determinedBy,"exchange");
    assert.deepEqual(field(direct,name).derivation.fixedArguments,["start.req"]);
  }
  assert.deepEqual(any.startChecks.equal,[]);
  assert.equal(field(any,"key").status,"varies");
  assert.equal(field(direct,"amount").status,"varies");
  const lookup = payouts.find(x=>x.event==="Bank.bank_lookup::NotFound");
  assert.equal(field(lookup,"token.req").derivation.requestFields[0].name,"Bank.bank_lookup.key");
  assert.equal(field(lookup,"token.req").determinedBy,"exchange");
  assert.equal(field(lookup,"token.approver").status,"varies");
});

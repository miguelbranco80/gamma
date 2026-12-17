// A saved record may get a local name. The selected recipient depends
// on a helper whose two forms must preserve short-circuiting and errors.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=`module Parcel
version 1
type Desk { code: String, limit: Int }
type Choice { recipient: String, desk: Desk }
type Plan { first: Choice, other: Option<Choice> }
type Selection = Hold | Release(Choice)
type Positive = Int where self > 0
fn positive(n: Int) -> Positive { n }
fn select(p: Plan, n: Int) -> Selection {
  match p.other {
    None => if n == p.first.desk.limit { Release(p.first) } else { Hold }
    Some(next) => if n == next.desk.limit { Release(next) } else { Hold }
  }
}
event { Book { size: Int } }
external Depot {
  send ship(code: String, limit: Int, recipient: String, timeout: Duration)
    -> Accepted | TimedOut | UncertainCrash
}
states v1 { Ready(Plan) Shipping terminal Held terminal Sent }
machine Parcel(plan: Plan, backup: Plan) uses Depot {
  init() => enter Ready(plan)
  state Ready(saved) {
    on Book(b) => {
      match select(saved, b.size) {
        Hold => { enter Held }
        Release(item) => {
          send Depot.ship(saved.first.desk.code, saved.first.desk.limit, item.recipient, timeout: 2s)
          enter Shipping
        }
      }
    }
  }
  state Shipping {
    ignore Book
    on Depot.ship::{Accepted | TimedOut | UncertainCrash} => enter Sent
  }
}
contract { enforce lower on Depot.ship(code, limit, name) => limit >= 0 }`;
const fields="saved.first.desk.code, saved.first.desk.limit";
const direct="send Depot.ship("+fields;
const named="let first = saved.first\n          send Depot.ship(first.desk.code, first.desk.limit";
const pick="if n == next.desk.limit { Release(next) } else { Hold }";
const inverted="if n != next.desk.limit { Hold } else { Release(next) }";
const order=(code,limit,recipient)=>({recipient,desk:{code,limit}});
const first=order("A",2,"Ada"), next=order("B",4,"Ben");
const other=choice=>choice ? {tag:"Some",value:choice} : {tag:"None"};
const plan=(second=next)=>({first,other:other(second)});

async function build(t,body) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-alias-choice-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"parcel.gamma");
  writeFileSync(file,body);
  const {bindings:{parcelMachine:m}}=await compile(gamma,file);
  async function deliver(size,p=plan(),adapt=x=>x) {
    const store=new SqliteGammaStore({dbPath:":memory:",nowMs:()=>7,bootId:"one"});
    const deliveries=[];
    const runner=createRunner(m,store,{
      execEmit:assert.fail,
      async execSend({kind,payload}) {
        assert.equal(kind,"Depot.ship");
        deliveries.push(adapt(payload));
        return {tag:"Accepted"};
      }
    });
    try {
      runner.create("box",{plan:p,backup:{first:order("C",7,"Carol"),other:other(null)}});
      try {runner.dispatch("box",{kind:"Book",payload:{size}});}
      catch (e) {
        assert.deepEqual(runner.getState("box").state,{tag:"Ready",value:p});
        assert.equal(store.db.prepare("SELECT count(*) AS n FROM outbox").get().n,0);
        throw e;
      }
      await runner.pump("box");
      assert.equal(runner.getState("box").state.tag,deliveries.length?"Sent":"Held");
      return deliveries;
    } finally {store.close();}
  }
  return {file,deliver};
}

function compare(a,b,proved) {
  const results=[[a,b],[b,a]].map(([x,y])=>{
    const r=spawnSync(gamma,["refine",x.file,y.file,"--json"],{encoding:"utf8",timeout:30000});
    assert.ifError(r.error);
    const p=JSON.parse(r.stdout);
    assert.equal(r.status,{proved:0,changed:1,unverified:2}[p.status],r.stdout);
    assert.equal(p.status==="proved",proved,r.stdout);
    if (proved) {
      assert.ok(p.proven.includes("freshDecisionEquivalence"));
      assert.deepEqual(p.obligations,[]);
      assert.equal(p.enforcement,"included");
    }
    return p;
  });
  if (proved) assert.equal(results[0].commonDigest,results[1].commonDigest);
  return results[0].normalizations;
}

test("named record projections and a switched choice inside a helper preserve the observed request",async t=>{
  const a=await build(t,source);
  for (const [text,rules] of [
    [source.replace(direct,named),["a local alias"]],
    [source.replace(pick,inverted),["an inverted equality branch"]],
    [source.replace(direct,named).replace(pick,inverted),["a local alias","an inverted equality branch"]],
    [source.replace(direct,named).replace(pick,inverted.replace("n != next.desk.limit","!(n == next.desk.limit)")),
      ["a local alias","a negated test with swapped branches"]]
  ]) {
    const b=await build(t,text);
    const proof=compare(a,b,true);
    for (const rule of rules) assert.ok(proof.includes(rule));
    for (const second of [null,next,order("C",2,"Carol")]) for (const n of [-1,0,2,4,7]) {
      const expected=(second??first).desk.limit===n ? [{code:"A",limit:2,recipient:(second??first).recipient}] : [];
      for (const version of [a,b]) assert.deepEqual(await version.deliver(n,plan(second)),expected);
    }
  }
  // Independently perturb the recipient after a correct Gamma delivery.
  const stale=await a.deliver(4,plan(),p=>({...p,recipient:"Ada"}));
  assert.deepEqual(stale,[{code:"A",limit:2,recipient:"Ada"}]);
  assert.notDeepEqual(stale,await a.deliver(4));
});

test("the matcher keeps each chosen record, branch and field",async t=>{
  const a=await build(t,source);
  const edited=source.replace(direct,named).replace(pick,inverted);
  for (const [text,expected] of [
    [edited.replace("else { Release(next) }","else { Release(p.first) }"),[{code:"A",limit:2,recipient:"Ada"}]],
    [edited.replace("if n != next","if n == next"),[]],
    [edited.replace("ship(first.desk.code","ship(item.desk.code"),[{code:"B",limit:2,recipient:"Ben"}]],
    [edited.replace("first.desk.limit, item","item.desk.limit, item"),[{code:"A",limit:4,recipient:"Ben"}]]
  ]) {
    const b=await build(t,text);
    compare(a,b,false);
    assert.deepEqual(await b.deliver(4),expected);
    assert.notDeepEqual(await a.deliver(4),expected);
  }
});

test("a second binder cannot capture a saved record, even across another use",async t=>{
  const a=await build(t,source.replace(direct,"let saved = backup "+direct));
  const b=await build(t,source.replace(direct,named.replace("send","let saved = backup send")));
  compare(a,b,false);
  assert.deepEqual(await a.deliver(4),[{code:"C",limit:7,recipient:"Ben"}]);
  assert.deepEqual(await b.deliver(4),[{code:"A",limit:2,recipient:"Ben"}]);
  const c=await build(t,source.replace(direct,named).replace("limit, item.recipient","limit, first.recipient"));
  compare(b,c,false);
  assert.deepEqual(await c.deliver(4),[{code:"A",limit:2,recipient:"Ada"}]);
});

test("switching an inner test retains the shadowed match binding inside the result record",async t=>{
  const old="if n == next.desk.limit { next.recipient } else { candidate.recipient }";
  const turn="if n != next.desk.limit { candidate.recipient } else { next.recipient }";
  const body=source.replace(pick,`if n >= 0 {
      let candidate = next
      let next = p.first
      Release(candidate with { recipient: ${old} })
    } else { Hold }`);
  const a=await build(t,body), b=await build(t,body.replace(old,turn));
  const c=await build(t,body.replace(old,turn.replace("next.desk","candidate.desk")));
  compare(a,b,true);
  compare(a,c,false);
  for (const version of [a,b]) {
    assert.deepEqual(await version.deliver(-1),[]);
    assert.deepEqual(await version.deliver(2),[{code:"A",limit:2,recipient:"Ada"}]);
    assert.deepEqual(await version.deliver(4),[{code:"A",limit:2,recipient:"Ben"}]);
  }
  assert.deepEqual(await c.deliver(2),[{code:"A",limit:2,recipient:"Ben"}]);
});

test("swapping arms preserves the first failure without speculating either branch",async t=>{
  const partial="if positive(n) == 8 / n { Release(next) } else { Hold }";
  const turn="if positive(n) != 8 / n { Hold } else { Release(next) }";
  const a=await build(t,source.replace(pick,partial)), b=await build(t,source.replace(pick,turn));
  const c=await build(t,source.replace(pick,turn.replace("positive(n) != 8 / n","8 / n != positive(n)")));
  compare(a,b,true);
  compare(a,c,false);
  for (const version of [a,b,c]) assert.deepEqual(await version.deliver(0,plan(null)),[]);
  for (const version of [a,b]) await assert.rejects(version.deliver(0),{name:"RefinementError"});
  await assert.rejects(c.deliver(0),{name:"ArithmeticError",operator:"/"});
  const chosen="if n == 0 { Hold } else { Release(next with { desk: Desk { code: next.desk.code, limit: 8 / n } }) }";
  const switched="if n != 0 { Release(next with { desk: Desk { code: next.desk.code, limit: 8 / n } }) } else { Hold }";
  const yes=await build(t,source.replace(pick,chosen)), no=await build(t,source.replace(pick,switched));
  compare(yes,no,true);
  for (const version of [yes,no]) {
    assert.deepEqual(await version.deliver(0),[]);
    assert.deepEqual(await version.deliver(1),[{code:"A",limit:2,recipient:"Ben"}]);
  }
});

test("a new guard, checked helper or eager computation must survive a field substitution",async t=>{
  const a=await build(t,source), text=source.replace(direct,named).replace(pick,inverted);
  for (const [edit,error] of [
    [text.replace("limit >= 0","limit >= 3"),"ContractError"],
    [text.replace("let first = saved.first","let stopped = 1 / (b.size - 4) let first = saved.first"),"ArithmeticError"],
    [text.replace("let first = saved.first","let stopped = positive(b.size - 4) let first = saved.first"),"RefinementError"]
  ]) {
    const b=await build(t,edit);
    compare(a,b,false);
    await assert.rejects(b.deliver(4),{name:error});
    assert.deepEqual(await b.deliver(0),[]);
  }
});

// Compare checked sources both ways. Run their original generated decisions
// and observe the committed request at an independent adapter.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname,"../../compiler/target/release/gamma");
const reversed = {
  reject:"!(saved.urgent == r.urgent) || !local || !r.active",
  style:'if !saved.urgent { "blue" } else { "red" }',
  copies:"1 + 2",
};

async function program(t,{
  reject="!r.active || !local || r.urgent != saved.urgent",
  style='if saved.urgent { "red" } else { "blue" }',
  copies="3", rule="slip.room == card.room", prepare="", helper="", invert=false,
}={}) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-print-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"print.gamma");
  const issue = `${prepare}
    let slip = Slip { room: saved.room, style: ${style}, copies: ${copies} }
    send Press.print(slip, timeout: 3s)
    enter Pending`;
  const hold = "stay Ready(saved)";
  writeFileSync(file,`module Print
version 1
type Card { room: String, urgent: Bool }
type Slip { room: String, style: String, copies: Int }
type Positive = Int where self > 0
${helper}
event { Request { room: String, active: Bool, urgent: Bool, credits: Int } }
external Press {
  send print(slip: Slip, timeout: Duration) -> Done | TimedOut | UncertainCrash
}
states v1 { Ready(Card) Pending terminal Finished }
machine Print(card: Card) uses Press {
  init() => enter Ready(card)
  state Ready(saved) {
    on Request(r) => {
      let local = r.room == saved.room && r.credits >= 2
      if ${reject} { ${invert ? issue : hold} } else { ${invert ? hold : issue} }
    }
  }
  state Pending {
    ignore Request
    on Press.print::{Done | TimedOut | UncertainCrash} => enter Finished
  }
}
contract { enforce assigned on Press.print(slip) => ${rule} }`);
  const {bindings:{printMachine}} = await compile(gamma,file);
  async function run(change={},priority=false) {
    const store = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>37});
    const calls = [];
    const runner = createRunner(printMachine,store,{
      execEmit:assert.fail,
      async execSend({kind,payload}) {
        assert.equal(kind,"Press.print");
        calls.push(payload.slip);
        return {tag:"Done"};
      },
    });
    try {
      runner.create("one",{card:{room:"R",urgent:priority}});
      const payload = {room:"R",active:true,urgent:false,credits:2,...change};
      runner.dispatch("one",{kind:"Request",payload});
      await runner.pump("one");
      assert.equal(runner.getState("one").state.tag,calls.length ? "Finished" : "Ready");
      return calls;
    } catch (error) {
      assert.equal(runner.getState("one").version,1);
      assert.equal(store.db.prepare("SELECT count(*) n FROM outbox").get().n,0);
      assert.deepEqual(calls,[]);
      throw error;
    } finally { store.close(); }
  }
  return {file,run};
}

function compare(a,b,proved) {
  const results = [[a,b],[b,a]].map(([x,y])=>{
    const r = spawnSync(gamma,["refine",x.file,y.file,"--json"],{encoding:"utf8",timeout:20000});
    assert.ifError(r.error);
    const info = JSON.parse(r.stdout);
    assert.equal(r.status,{proved:0,changed:1,unverified:2}[info.status],r.stdout);
    assert.equal(info.status==="proved",proved,r.stdout);
    return info;
  });
  if (proved) {
    assert.equal(results[0].commonDigest,results[1].commonDigest);
    assert.deepEqual(results[0].obligations,[]);
    assert.equal(results[0].enforcement,"included");
  }
  return results[0].normalizations;
}

const slip = (copies=3,style="blue")=>[{room:"R",style,copies}];

test("a saved Bool, a computed local and a record field preserve the actual print job",async t=>{
  const a = await program(t), b = await program(t,reversed);
  const proof = compare(a,b,true);
  for (const rule of ["a negated test with swapped branches","the order or negation of total comparisons",
    "checked integer arithmetic on literals"]) assert.ok(proof.includes(rule));
  const bit = [false,true];
  for (const priority of bit) for (const urgent of bit) for (const active of bit) {
    for (const room of ["R","S"]) for (const credits of [1,2,3]) {
      const expected = active && priority===urgent && room==="R" && credits>=2
        ? slip(3,priority ? "red" : "blue") : [];
      for (const version of [a,b]) assert.deepEqual(await version.run({urgent,active,room,credits},priority),expected);
    }
  }
  for (const [edit,input,expected] of [
    [{style:'if !saved.urgent { "red" } else { "blue" }'},{},slip(3,"red")],
    [{copies:"1 + 3"},{},slip(4)],
    [{reject:"!local || r.urgent != saved.urgent"},{active:false},slip()],
    [{reject:reversed.reject.replace("!(","(")},{},[]],
    [{reject:reversed.reject.replace("||","&&")},{urgent:true},slip()],
  ]) {
    const changed = await program(t,{...reversed,...edit});
    compare(a,changed,false);
    assert.notDeepEqual(await a.run(input),expected);
    assert.deepEqual(await changed.run(input),expected);
  }
});

test("inverting a choice keeps the same failing condition and evaluates only the selected arm",async t=>{
  const condition = "6 / r.credits > 0";
  const a = await program(t,{reject:condition});
  const b = await program(t,{reject:"!("+condition+")",invert:true});
  compare(a,b,true);
  for (const v of [a,b]) {
    assert.deepEqual(await v.run({credits:2}),[]);
    assert.deepEqual(await v.run({credits:-2}),slip());
    await assert.rejects(v.run({credits:0}),{name:"ArithmeticError",operator:"/"});
  }

  const branch = copies=>program(t,{reject:"!r.active",copies});
  const x = await branch("if saved.urgent { 8 / r.credits } else { 3 }");
  const y = await branch("if !saved.urgent { 1 + 2 } else { 8 / r.credits }");
  const wrong = await branch("if !saved.urgent { 8 / r.credits } else { 1 + 2 }");
  compare(x,y,true);
  compare(x,wrong,false);
  for (const v of [x,y]) {
    assert.deepEqual(await v.run({credits:0}),slip());
    assert.deepEqual(await v.run({credits:2},true),slip(4,"red"));
    await assert.rejects(v.run({credits:0},true),{name:"ArithmeticError",operator:"/"});
  }
  await assert.rejects(wrong.run({credits:0}),{name:"ArithmeticError",operator:"/"});
});

test("short-circuit order still protects division, checked arguments and helper results",async t=>{
  for (const [left,op,right,helper,input,expected,error] of [
    ["r.credits == 0","||","12 / r.credits == 4","",{credits:0},[],"ArithmeticError"],
    ["r.credits != 0","&&","12 / r.credits == 4","",{credits:0},slip(),"ArithmeticError"],
    ["!r.active","||","accept(r.credits)","fn accept(n: Nat) -> Bool { n >= 2 }",
      {active:false,credits:-1},[],"ProtocolError"],
    ["r.active","&&","positive(r.credits) > 0","fn positive(n: Int) -> Positive { n }",
      {active:false,credits:-1},slip(),"RefinementError"],
  ]) {
    const decision = (x,y)=>program(t,{reject:[x,op,y].join(" "),helper});
    const before = await decision(left,right), after = await decision(right,left);
    compare(before,after,false);
    assert.deepEqual(await before.run(input),expected);
    await assert.rejects(after.run(input),{name:error});
  }
});

test("helpers, binding validators and send guards stay attached after rewrites",async t=>{
  const raw = await program(t,{...reversed,reject:"!r.active",copies:"r.credits"});
  for (const [edit,error] of [
    [{helper:"fn natural(n: Nat) -> Int { n }",copies:"natural(r.credits)"},"ProtocolError"],
    [{helper:"fn check(n: Positive) -> Int { n }",prepare:"let valid = check(r.credits)",copies:"valid"},"RefinementError"],
    [{rule:"slip.room == card.room && slip.copies >= 0"},"ContractError"],
  ]) {
    const restrictive = await program(t,{reject:"!r.active",copies:"r.credits",...edit});
    compare(raw,restrictive,false);
    assert.deepEqual(await restrictive.run({credits:3}),slip());
    assert.deepEqual(await raw.run({credits:-1}),slip(-1));
    await assert.rejects(restrictive.run({credits:-1}),{name:error});
  }
});

test("literal folding checks every intermediate and truncates signed division toward zero",async t=>{
  const max = Number.MAX_SAFE_INTEGER;
  for (const [expression,value] of [
    ["(-7) / 2",-3],["7 / (-2)",-3],["(-1) / 2",0],["(-4 + 7) * (5 - 3)",6],
    ["9007199254740990 + 1",max],["9007199254740991 / 3",3002399751580330],
  ]) {
    const a = await program(t,{copies:expression}), b = await program(t,{copies:String(value)});
    compare(a,b,true);
    for (const v of [a,b]) assert.deepEqual(await v.run(),slip(value));
  }
  for (const [expression,value,operator] of [
    ["(9007199254740991 + 1) - 1",max,"+"],
    ["(-9007199254740991 - 1) + 1",-max,"-"],
    ["(9007199254740991 * 9007199254740991) * 0",0,"*"],
    ["0 * (7 / 0)",0,"/"],
  ]) {
    const a = await program(t,{copies:expression}), b = await program(t,{copies:String(value)});
    compare(a,b,false);
    assert.deepEqual(await a.run({active:false}),[]);
    await assert.rejects(a.run(),{name:"ArithmeticError",operator});
    assert.deepEqual(await b.run(),slip(value));
  }
});

test("swapping the entire decision also works for disjunctions and repeated negation",async t=>{
  const reject = "!r.active || !local || r.urgent != saved.urgent";
  const original = await program(t,{reject});
  for (const edit of [
    {reject:"!("+reject+")",invert:true},
    {reject:"!!("+reject+")"},
    {reject:"local && saved.urgent == r.urgent && r.active",invert:true},
  ]) {
    const after = await program(t,edit);
    compare(original,after,true);
    assert.deepEqual(await after.run(),slip());
    assert.deepEqual(await after.run({active:false}),[]);
  }
  const wrong = await program(t,{reject:"!("+reject+")"});
  compare(original,wrong,false);
  assert.deepEqual(await wrong.run(),[]);

  const partial = "r.credits == 0 || 12 / r.credits == 4";
  const before = await program(t,{reject:partial});
  const after = await program(t,{reject:"!!!("+partial+")",invert:true});
  compare(before,after,true);
  for (const v of [before,after]) {
    assert.deepEqual(await v.run({credits:0}),[]);
    assert.deepEqual(await v.run({credits:2}),slip());
  }
});

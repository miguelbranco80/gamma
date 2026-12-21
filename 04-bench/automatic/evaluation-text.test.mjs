import assert from "node:assert/strict";
import { alteredPlan } from "./plan-mutation.mjs";
import { constants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { induct, inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const limit = constants.MAX_STRING_LENGTH;
const trial = (expr,result="String",defs="") => `module Text
version 1
` + defs + `
states v1 { terminal End(` + result + `) }
machine Text(a: String, b: String, flag: Bool, n: Int) {
  init() => enter End(` + expr + `)
}`;

function setup(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-text-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,text);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const proof = sourceFacts(gamma,file,dir);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.evaluation.status,"analyzed",proof.evaluation.error);
  return {dir,file,proof,sites:proof.evaluation.sites,plan:inductionPlan(gamma,file,proof.digest)};
}

function solve(input) {
  const r = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
  assert.equal(r.status,0,r.stderr+r.stdout);
  return r.stdout.trim();
}

test("UTF-16, repeated arguments and conditional choices agree with independent SQLite results",async t => {
  const helper = `fn phrase(a: String, b: String, flag: Bool) -> String {
  let part = "🍎" + a
  let pair = if flag { part + b } else { part + "♠" }
  pair + part
}`;
  const {dir,file,proof,sites,plan} = setup(t,trial("phrase(a, b, flag)","String",helper));
  const [site] = sites;
  assert.equal(site.status,"string-margin");
  const maxInput = Math.floor((limit - 5) / 3);
  assert.deepEqual(site.text,{fixed:5,copies:3,joins:4,limit,maxInput});
  // A size bound cannot give the joined contents a fixed identity.
  const {vars,routes}=plan.handlers[0], result=routes[0].updates.saved;
  const [id,pair,part]=plan.joins.find(([term])=>term===result);
  assert.equal(id,result);
  assert.deepEqual(plan.joins.find(([term])=>term===part),[part,String(plan.strings.indexOf("🍎")),vars["start.a"]]);
  assert.ok(plan.smt.includes("(define-fun "+pair+" () Int (ite "+vars["start.flag"]+" "));
  for (const op of ["=","distinct"]) {
    const same="("+op+" "+result+" "+vars["start.a"]+")";
    assert.equal(solve(plan.smt+"(assert (and "+plan.handlers[0].domain+" "+same+"))\n(check-sat)\n"),"sat");
  }
  const {bindings:{textMachine:m}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"lengths",nowMs:()=>0});
  t.after(() => store.close());
  let count = 0;
  const names = ["","x","x\u0301","μ","🍎","😀abc"," ","a".repeat(33)];
  for (const a of names) for (const b of names) for (const flag of [false,true]) {
    const id = "row-" + count++;
    store.createInstance(m,id,{a,b,flag,n:0});
    const value = store.getState(id).state.value;
    assert.equal(value,"🍎" + a + (flag ? b : "♠") + "🍎" + a);
    assert.ok(value.length <= site.text.fixed + site.text.copies * Math.max(a.length,b.length));
  }
  assert.equal(count,128);
  const cert = readFileSync(join(dir,proof.evaluation.proof.file),"utf8");
  assert.equal(hash(cert),proof.evaluation.proof.digest);
  assert.equal(solve(cert),"unsat");
  assert.equal(solve(cert.replace("(* 3 " + maxInput + ")","(* 3 " + (maxInput + 1) + ")")),"sat");
  const lines = [];
  printInduction(proof,l => lines.push(l));
  assert.match(lines.join("\n"),/string length bound.*\n.*UTF-16/);
  // No huge string has to be allocated to exercise an impossible size.
  plan.handlers[0].sites[0].text.fixed = limit + 1;
  assert.throws(()=>induct(plan),/Decision coverage mismatch/);
  const tooLong = induct(alteredPlan(gamma,file,p=>{p.handlers[0].sites[0].text.fixed = limit + 1;})).evaluation;
  assert.equal(tooLong.counts.unsupported,1);
  assert.equal(tooLong.proof,undefined);
});

test("a string size premise cannot conceal eager arithmetic or a clock boundary",async t => {
  const helper = `fn drop(a: String, n: Int) -> String {
  let ignored = n + 1
  "line:" + a
}`;
  const open = setup(t,trial("drop(a,n)","String",helper));
  assert.equal(open.sites[0].status,"open");
  const replay = await expressionReplay(gamma,open.file,open.proof);
  assert.equal(replay.status,"failed",replay.error);
  assert.equal(replay.firstFailure.trace[0].init.n,Number.MAX_SAFE_INTEGER);
  const {bindings:{textMachine:m}} = await compile(gamma,open.file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"error",nowMs:()=>0});
  t.after(() => store.close());
  assert.throws(() => store.createInstance(m,"bad",{a:"x",b:"",flag:false,n:Number.MAX_SAFE_INTEGER}),ArithmeticError);
  const mixed = setup(t,trial('if a + "!" == b { now + 2s } else { now }',"Instant"));
  const [joint] = mixed.sites;
  assert.equal(joint.status,"string-margin");
  assert.equal(joint.marginMs,2000);
  assert.equal(joint.text.maxInput,limit-1);
  const lit = setup(t,trial('"á" + "🍎"'));
  assert.equal(lit.sites[0].status,"proved");
  assert.equal(lit.sites[0].text.fixed,3);
  assert.equal(lit.sites[0].text.copies,0);
});

test("approval, task returns and a repeated message get separate environmental limits", t => {
  const rows = name => setup(t,stripped("04-bench/" + name + ".gamma")).sites
    .filter(s => s.status === "string-margin").map(s => [s.label,s.text.fixed,s.text.copies]);
  assert.deepEqual(rows("exp2-payout/payout"),[["let bh.check_id",7,1],["let ch.check_id",11,1],
    ["condition",5,2],["let key",7,1]]);
  assert.deepEqual(rows("exp6-first-use/rooms/main"),[["Returned",18,3],["Returned",18,3]]);
  assert.deepEqual(rows("exp7-pi/proposal"),[["Tools.finish.text",7,2],["Tools.receipt.text",7,2],["Tools.receipt.text",7,2]]);
});

const routes=`module Routing
version 1
event {}
states v1 { Waiting terminal Dispatched(Int) }
machine Routing(region: String, route: String, seats: Nat) {
  init() => enter Waiting
  state Waiting after 1s => Tick {
    on Tick => {
      if region + "-" + route == "coast-rapid" {
        enter Dispatched(100 / seats)
      } else { enter Dispatched(100) }
    }
  }
}
contract { liveness done: always (in Waiting ~> is_terminal) }`;

test("a text guard hides a valid start whose only timer cannot commit",async t=>{
  const {dir,file}=setup(t,routes);
  const verify=invoke(dir,gamma,["verify",file,"--require","Live_done","--json"]);
  const report=JSON.parse(verify.stdout);
  assert.equal(verify.status,1);
  assert.equal(report.status,"unverified");
  assert.equal(report.controlStatus,"bounded");
  assert.equal(report.claims.find(c=>c.name==="Live_done").status,"bounded");
  assert.deepEqual(report.diagnostics.map(d=>d.code),["E0830"]);
  assert.equal(report.evaluations.failure.replayed,true);
  const review=invoke(dir,gamma,["review",file,"--out","report","--brief"]);
  assert.equal(review.status,1,review.stdout);
  assert.match(review.stdout,/SQLite with guards .*Waiting on Tick .*division by zero/);
  const e=JSON.parse(readFileSync(join(dir,"report/report.json"))).evidence.currentExpressions;
  assert.equal(e.explored.replays,0);
  assert.equal(e.withText.explored.replays,1);
  const {trace,replayed,target}=e.firstFailure;
  assert.equal(replayed,true);
  assert.equal(target.status,"open");
  const start={region:"coast",route:"rapid",seats:0};
  assert.deepEqual(trace[0].init,start);
  assert.equal(trace[1].event.kind,"Tick");
  assert.equal(trace[1].atMs,1000);

  // Independent of the solver and the scripted replay. The failed
  // decision rolls back the timer retirement, including across reopens.
  const {bindings:{routingMachine}}=await compile(gamma,file);
  let now=0;
  for (const bootId of ["a","b"]) {
    const store=new SqliteGammaStore({dbPath:join(dir,"route.db"),bootId,nowMs:()=>now});
    try {
      const r=createRunner(routingMachine,store,{execSend:assert.fail,execEmit:assert.fail});
      if (!now) {
        r.create("fault",start);
        r.create("positive",{...start,seats:2});
        r.create("other",{...start,region:"hill"});
        now=1000;
        for (const [id,value] of [["positive",50],["other",100]]) {
          await r.pump(id);
          assert.deepEqual(r.getState(id).state,{tag:"Dispatched",value});
        }
      }
      await assert.rejects(r.pump("fault"),/division by zero/);
      assert.equal(r.getState("fault").state.tag,"Waiting");
      assert.equal(r.wake("fault").kind,"RunnableNow");
      now+=1000;
    } finally {store.close();}
  }
});

async function searchText(t,source) {
  const {file,proof}=setup(t,source);
  return expressionReplay(gamma,file,proof);
}

test("try another split, respect repeated fields and discard invalid inputs",async t=>{
  const guard='region + "-" + route == "coast-rapid"';
  const reversed=routes.replace(guard,'"port-west-east" == region + "-" + route && region == "port-west"');
  const r=await searchText(t,reversed);
  assert.equal(r.withText.answers,2);
  assert.deepEqual(r.firstFailure.trace[0].init,{region:"port-west",route:"east",seats:0});
  const repeated=routes.replace('region + "-" + route','region + "-" + region');
  assert.equal((await searchText(t,repeated)).status,"sampled");
  const same=await searchText(t,repeated.replace("coast-rapid","valley-valley"));
  assert.equal(same.firstFailure.trace[0].init.region,"valley");
  const blocked=routes.replace("region: String","region: Region")
    .replace("event {}",'type Region = String where self != "coast"\nevent {}');
  assert.equal((await searchText(t,blocked)).status,"sampled");
  assert.equal(await searchText(t,routes.replace("100 / seats","100 / 4")),undefined);
});

test("reconstruct a saved caller value and a second event at the failing step",async t=>{
  const r=await searchText(t,`module Ledger
version 1
event { Label { customer: String } Submit { batch: String, size: Nat } }
states v1 { Empty Marked(String) terminal Billed(Int) }
machine Ledger {
  init() => enter Empty
  state Empty {
    on Label(a) => enter Marked(a.customer)
    ignore Submit
  }
  state Marked(saved) {
    ignore Label
    on Submit(b) => {
      if saved + ":" + b.batch == "south:import" { enter Billed(100 / b.size) }
      else { enter Billed(100) }
    }
  }
}`);
  const {trace,replayed}=r.firstFailure;
  assert.equal(replayed,true);
  assert.deepEqual(trace.slice(1).map(x=>x.event),[
    {kind:"Label",payload:{customer:"south"}},{kind:"Submit",payload:{batch:"import",size:0}}]);
});

test("a text suggestion cannot bypass a reply guard",async t=>{
  const source=`module Ledger
version 1
type Batch { customer: String, batch: String, size: Nat }
external LedgerRemote {
  send readonly fetch(timeout: Duration) -> Report(Batch) | TimedOut
}
states v1 { Waiting terminal Billed(Int) }
machine Ledger uses LedgerRemote {
  init() => { send LedgerRemote.fetch(timeout: 1s) enter Waiting }
  state Waiting {
    on LedgerRemote.fetch::Report(b) => {
      if b.customer + ":" + b.batch == "south:import" { enter Billed(100 / b.size) }
      else { enter Billed(100) }
    }
    on LedgerRemote.fetch::TimedOut => enter Billed(100)
  }
}`;
  const exposed=await searchText(t,source);
  assert.equal(exposed.firstFailure.event,"LedgerRemote.fetch::Report");
  const protectedRun=await searchText(t,source+
    '\ncontract { enforce positive on LedgerRemote.fetch::Report(b) => b.customer != "south" || b.size > 0 }');
  assert.ok(protectedRun.withText.explored.guarded>0);
  assert.equal(protectedRun.firstFailure,undefined);
});

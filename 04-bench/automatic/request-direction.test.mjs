import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import test from "node:test";
import {ArithmeticError,createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {change} from "../../compiler/bin/model/receipt-run.mjs";
import {replyInfluence} from "../../compiler/bin/model/reply-influence.mjs";
import {influenceExamples} from "../../compiler/bin/model/reply-influence-run.mjs";
import {requestEchoes} from "../../compiler/bin/model/request-echoes.mjs";
import {requestDirections,checkedDirections} from "../../compiler/bin/model/request-direction.mjs";
import {directionTrials} from "../../compiler/bin/model/request-direction-run.mjs";
import {describe} from "../../compiler/bin/model/request-direction-text.mjs";
import {directionLines,reviewDirections} from "../../compiler/bin/model/request-direction-review.mjs";
import {requestRecords} from "../../compiler/bin/model/request-records.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const original=readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
const M=Number.MAX_SAFE_INTEGER;

async function analyze(t,source) {
  const {file,dir}=fixture(t,source);
  const facts=sourceFacts(gamma,file);
  const report=await requestDirections(gamma,file,facts,dir);
  assert.equal(report?.status,"analyzed",report?.error);
  const rows=checkedDirections(report,facts.digest,dir);
  assert.deepEqual(rows,report.rows);
  assert.deepEqual(checkedDirections(report,"different",dir),[]);
  const path=join(dir,report.proof.file),bytes=readFileSync(path);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),report.proof.expected);
  writeFileSync(path,"(check-sat)");
  assert.deepEqual(checkedDirections(report,facts.digest,dir),[]);
  writeFileSync(path,bytes);
  const stale=structuredClone(report);
  stale.rows[0].signs.below="stale";
  assert.deepEqual(checkedDirections(stale,facts.digest,dir),[]);
  return {file,dir,facts,report,rows};
}

for (const [name,condition,lower,upper] of [
  ["unchanged",null,0,0],
  ["independent quantities","",-M,M],
  ["at most","<= round.run.copies",-M,0],
  ["at least",">= round.run.copies",0,M],
  ["strictly fewer","< round.run.copies",-M,-1],
  ["strictly more","> round.run.copies",1,M],
  ["a positive margin","<= round.run.copies + 4",4-M,4]
]) test("one file · "+name,async t=>{
  const source=condition===null?original:original.replace("q.run == round.run",
    "q.run.artwork == round.run.artwork"+(condition?" && q.run.copies "+condition:""));
  const {file,dir,facts,report,rows}=await analyze(t,source);
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.equal(row.saved,"saved.run.copies");
  assert.equal(row.sent,"sent.quote.run.copies");
  assert.deepEqual(row.bounds,{lower:String(lower),upper:String(upper)});
  const verdict=excluded=>excluded?"excluded":"open";
  assert.deepEqual(row.signs,{below:verdict(lower>=0),equal:verdict(lower>0 || upper<0),above:verdict(upper<=0)});
  const echoes=await requestEchoes(gamma,file,facts.digest,dir);
  const analysis=await replyInfluence(gamma,file,facts.digest,dir,echoes);
  const {results}=await influenceExamples(gamma,file,analysis,dir);
  const {groups}=await directionTrials(gamma,file,report,analysis,results,dir);
  const text=describe(rows,analysis.rows,{groups,attempts:0}).join("\n");
  if (condition==="") {
    assert.match(text,/0 → 0, 1 → 1, 2 → 2, 3 → 3, 9007199254740991 → 9007199254740991/);
    assert.match(text,/all public views agree/);
    assert.match(text,/both limits were reached/);
    const stale=structuredClone(groups);
    stale[0].line++;
    assert.throws(()=>describe(rows,analysis.rows,{groups:stale}),/Missing reply exit/);
  }
  if (upper===4) assert.match(text,/≤ saved.run.copies \+ 4/);
  assert.deepEqual(groups.map(x=>x.reply).sort(),["Press.quote.hill::Offered","Press.quote.pier::Offered"]);
  for (const {samples,reply} of groups) {
    const fixed=samples.filter(s=>s.saved===2);
    assert.ok(fixed.length>=5);
    for (const t of fixed) {
      assert.equal(t.reads.find(c=>c.attemptId===t.read.event.attemptId).payload.run.copies,2);
      const allowed=t.offer-2>=lower && t.offer-2<=upper;
      assert.equal(!!t.call,allowed);
      if (allowed) assert.equal(t.sent,t.offer);
    }
    if (upper===4) {
      assert.equal(fixed.find(s=>s.offer===6).sent,6);
      assert.equal(fixed.find(s=>s.offer===7).call,undefined);
      assert.equal(samples.find(s=>s.saved===M-4).sent,0);
    }
    assert.ok(samples.some(s=>s.delta===String(lower)));
    assert.ok(samples.some(s=>s.delta===String(upper)));
    if (condition==="") {
      const [base]=fixed;
      assert.deepEqual(fixed.map(s=>s.sent),[2,1,3,0,M]);
      const proof=analysis.rows.find(r=>r.event===reply && r.field==="run.copies" && r.route===0);
      assert.equal(proof.claims.viewLater,"excluded");
      assert.equal(proof.claims["Press.book presence"],"excluded");
      for (const x of fixed.slice(1)) {
        assert.deepEqual(change(base.call,x.call,true).path,["payload","quote","run","copies"]);
        assert.deepEqual(base.initial,x.initial);
        assert.deepEqual(base.views,x.views);
      }
    }
  }
});

const Stock=`module Stock
version 1
type Batch { units: Nat }
external Conveyor {
  send box(batch: Batch, timeout: Duration) -> Sent | TimedOut | UncertainCrash
}
event { Ship { add: Bool } }
states v1 { Ready(Batch) Moving terminal Done }
machine Stock() uses Conveyor {
  init(batch: Batch) => enter Ready(batch)
  state Ready(batch) {
    on Ship(p) => {
      if p.add {
        send Conveyor.box(batch with { units: batch.units + 3 }, timeout: 5s)
        enter Moving
      } else {
        send Conveyor.box(batch, timeout: 5s)
        enter Moving
      }
    }
  }
  state Moving {
    ignore Ship
    on Conveyor.box::{Sent | TimedOut | UncertainCrash} => enter Done
  }
}
view v1 -> String { Ready(x) => "Before" Moving | Done => "After" }`;

test("a two-site proof needs no read replies or paired trials",async t=>{
  const {file}=fixture(t,Stock);
  const f=sourceFacts(gamma,file);
  const e={currentInduction:f,currentExecutions:{status:"sampled",program:{digest:f.digest}},
    requestRecords:await requestRecords(gamma,file,f)};
  e.requestDirections=await reviewDirections(gamma,file,e);
  assert.equal(e.requestDirections?.status,"analyzed",e.requestDirections?.error);
  assert.equal(e.requestDirections.trials.attempts,0);
  assert.match(directionLines(e,null,true).join(" "),/Ship · Proved · saved\.units ≤ Conveyor\.box\.batch\.units ≤ saved\.units \+ 3/);
  assert.doesNotMatch(directionLines(e).join(" "),/SQLite/);
  e.currentExecutions.program.digest="different";
  assert.deepEqual(directionLines(e),[]);
  assert.equal(await reviewDirections(gamma,file,e),undefined);
});

test("a second queue site can defeat equality without making the sign arbitrary",async t=>{
  const {rows:[row],file}=await analyze(t,Stock);
  assert.equal(row.lines.length,2);
  assert.deepEqual(row.bounds,{lower:"0",upper:"3"});
  const other=Stock.replace("batch.units + 3","batch.units - 3");
  const {rows:[down],file:otherFile}=await analyze(t,other);
  assert.deepEqual(down.bounds,{lower:"-3",upper:"0"});
  for (const [source,expected] of [[file,[10,13]],[otherFile,[10,7]]]) {
    const {bindings}=await compile(gamma,source),observed=[];
    for (const add of [false,true]) {
      const db=new SqliteGammaStore({dbPath:":memory:",bootId:"stock",nowMs:()=>0});
      const runner=createRunner(bindings.stockMachine,db,{execEmit:assert.fail,async execSend(c) {
        assert.equal(c.kind,"Conveyor.box");
        observed.push(c.payload.batch.units);
        return {tag:"Sent"};
      }});
      try {
        runner.create("one",{batch:{units:10}});
        runner.dispatch("one",{kind:"Ship",payload:{add}});
        await runner.pump("one");
      } finally {db.close();}
    }
    assert.deepEqual(observed,expected);
  }
});

test("a checked sum can exclude the opposite limit only when it runs",async t=>{
  const add="q.run.copies <= round.run.copies + 4";
  for (const bypass of [false,true]) {
    const comparison=bypass?"(q.cents == 1 || "+add+")":add;
    const source=original.replace("q.run == round.run","q.run.artwork == round.run.artwork && "+comparison);
    const {rows:[row],file}=await analyze(t,source);
    assert.deepEqual(row.bounds,bypass?{lower:String(-M),upper:String(M)}:{lower:String(4-M),upper:"4"});
    const {bindings}=await compile(gamma,file);
    for (const n of [M-4,M-3,M]) {
      const writes=[];
      let now=0;
      const db=new SqliteGammaStore({dbPath:":memory:",bootId:"guard",nowMs:()=>now});
      const runner=createRunner(bindings.dispatchMachine,db,{execEmit:assert.fail,async execSend(c) {
        if (c.kind==="Press.quote.hill") return {tag:"Offered",value:{press:"Hill",
          run:{artwork:"a",copies:0},ready:20000,expires:20000,cents:1,ticket:"h"}};
        if (c.kind==="Press.quote.pier") return {tag:"Busy"};
        assert.equal(c.kind,"Press.book");
        writes.push(c.payload.quote.run.copies);
        return {tag:"Gone"};
      }});
      try {
        runner.create("sample",{order:"o",due:30000,budget:1,run:{artwork:"a",copies:n}});
        await runner.pump("sample");
        assert.equal(runner.getState("sample").state.value.run.copies,n);
        now=10000;
        if (n<=M-4 || bypass) {
          await runner.pump("sample");
          assert.deepEqual(writes,[0]);
        } else {
          await assert.rejects(runner.pump("sample"),ArithmeticError);
          assert.deepEqual(writes,[]);
          assert.equal(runner.getState("sample").state.tag,"Collecting");
        }
      } finally {db.close();}
    }
  }
});

test("two valid Int values can have a difference outside the machine integer range",async t=>{
  const source=Stock.replace("units: Nat","units: Int").replace("add: Bool","add: Bool, amount: Int")
    .replace("batch.units + 3","p.amount");
  const {rows:[row],file}=await analyze(t,source);
  const edge=2n*BigInt(M);
  assert.deepEqual(row.bounds,{lower:String(-edge),upper:String(edge)});
  const {bindings}=await compile(gamma,file);
  for (const n of [-M,M]) {
    const observed=[];
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"signed",nowMs:()=>0});
    const runner=createRunner(bindings.stockMachine,db,{execEmit:assert.fail,async execSend(c) {
      assert.equal(c.kind,"Conveyor.box");
      observed.push(BigInt(c.payload.batch.units)-BigInt(n));
      return {tag:"Sent"};
    }});
    try {
      runner.create("one",{batch:{units:n}});
      runner.dispatch("one",{kind:"Ship",payload:{add:true,amount:-n}});
      await runner.pump("one");
    } finally {db.close();}
    assert.deepEqual(observed,[n<0?edge:-edge]);
  }
});

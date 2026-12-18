// A satisfiable source path is deliberately weaker than a reachable failure.
// Compare the proof with generated TypeScript and separate SQLite runs.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {invoke} from "./bare.mjs";
import test from "node:test";
import {ArithmeticError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {blockedExitLines,blockedExits,checkedClosure} from "../../compiler/bin/model/blocked-exits.mjs";
import {example} from "../../compiler/bin/model/blocked-exit-evidence.mjs";
import {exitQuery} from "../../compiler/bin/model/blocked-exit-query.mjs";
import {checkDecisions,CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const limits={bytes:4<<20};
const impossible=["sat","unsat","sat","unsat","sat"];
const possible=Array(5).fill("sat");
const inactive=Array(5).fill("unsat");
const ticks=`module Installments
version 1
type Budget = Int where self >= 1 && self <= 9600
states v1 {
  Waiting { elapsed: Int }
  terminal Closed(Int)
}
machine Installments(budget: Budget) {
  init() => enter Waiting { elapsed: 0 }
  state Waiting(s) after 1s => Tick {
    on Tick => {
      if s.elapsed >= 40 {
        let left = 40 - s.elapsed
        enter Closed(budget / left)
      } else {
        enter Waiting { elapsed: s.elapsed + 1 }
      }
    }
  }
}`;
const release=`module Reserve
version 1
type Units = Int where self >= 1 && self <= 500
type Release { units: Units }
external Ledger {
  send release(value: Release, timeout: Duration) -> Recorded | TimedOut | UncertainCrash
}
states v1 { Locked(Units) Sending terminal Closed }
machine Reserve(amount: Units) uses Ledger {
  init() => enter Locked(amount)
  state Locked(reserved) after 31d => End {
    on End => {
      let release = Release { units: amount - reserved }
      send Ledger.release(release, timeout: 10s)
      enter Sending
    }
  }
  state Sending {
    on Ledger.release::{Recorded | TimedOut | UncertainCrash} => enter Closed
  }
}`;
const meter=`module Survey
version 1
external Meter {
  send readonly sample(timeout: Duration) -> Reading | TimedOut
}
states v1 {
  Running { count: Int }
  terminal Closed(Int)
}
machine Survey uses Meter {
  init() => {
    send Meter.sample(timeout: 3s)
    enter Running { count: 0 }
  }
  state Running(s) {
    on Meter.sample::{Reading | TimedOut} => {
      if s.count >= 40 {
        enter Closed(240 / (40 - s.count))
      } else {
        send Meter.sample(timeout: 3s)
        enter Running { count: s.count + 1 }
      }
    }
  }
}`;

async function check(t,source,expected) {
  const {file,dir}=fixture(t,source);
  const r=await blockedExits(gamma,file,undefined,dir);
  assert.equal(r.status,"analyzed",r.error);
  rerunProof(r,dir,expected);
  return {r,file};
}

async function run(file,steps,jump=false) {
  const {bindings:{installmentsMachine:m}}=await compile(gamma,file);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"a",nowMs:()=>now});
  try {
    db.createInstance(m,"sample",{budget:11});
    if (jump) db.dispatchEvent(m,"sample",{kind:"Jump"});
    for (let i=0;i<steps;i++) {
      now+=1000;
      const [timer]=db.findDueTimers("sample",now);
      assert.equal(timer.dueAtMs,now);
      const fire=()=>db.dispatchEvent(m,"sample",{kind:"Tick",timerId:timer.timerId,payload:{at:now}});
      try {fire();}
      catch(e) {
        assert.ok(e instanceof ArithmeticError && i===steps-1);
        assert.deepEqual(db.findDueTimers("sample",now),[timer]);
      }
    }
    return db.getState("sample").state;
  } finally {db.close();}
}

test("one incoming step is enough at 500 and one million, even without a replay",async t=>{
  for (const n of [500,1000000]) {
    const source=ticks.replaceAll("40",String(n));
    const {r,file}=await check(t,source,impossible);
    assert.equal(r.closed.state,"Waiting");
    const [{launch,synthetic}]=r.observations;
    assert.equal(launch.state.value.elapsed,0);
    assert.equal(synthetic.state.value.elapsed,n);
    assert.equal(synthetic.name,"ArithmeticError");
    if (n===500) assert.deepEqual(await run(file,n+1),{tag:"Waiting",value:{elapsed:n}});
    const fixed=await check(t,source.replace("budget / left","budget / s.elapsed"),possible);
    assert.equal(fixed.r.closed,undefined);
    if (n===500) assert.deepEqual(await run(fixed.file,n+1),{tag:"Closed",value:0});
  }
});

test("an extra predecessor or another exit can let the workflow finish",async t=>{
  const alternate=stmt=>ticks.replace("version 1","version 1\nevent { Jump }")
    .replace("on Tick","on Jump => enter "+stmt+"\n    on Tick");
  const jump=await check(t,alternate("Waiting { elapsed: 41 }"),possible);
  assert.equal(jump.r.closed,undefined);
  assert.deepEqual(await run(jump.file,1,true),{tag:"Closed",value:-11});
  const escape=await check(t,alternate("Closed(3)"),[...possible,...impossible]);
  assert.equal(escape.r.closed,undefined);
  assert.deepEqual(await run(escape.file,0,true),{tag:"Closed",value:3});
  const mixed=await check(t,ticks.replace("budget / left","budget / (budget - 1)"),possible);
  assert.equal(mixed.r.closed,undefined);
  assert.deepEqual(await run(mixed.file,41),{tag:"Closed",value:1});
  const dead=await check(t,ticks.replace(">= 40",">= 40 && budget < 1"),inactive);
  assert.equal(dead.r.rows[0].status,"inactive");
  assert.equal(dead.r.closed,undefined);
  assert.equal(dead.r.observations,undefined);
});

test("check the outgoing validator and count every reply route",async t=>{
  const bad=await check(t,release,impossible);
  assert.equal(bad.r.closed.state,"Locked");
  assert.equal(bad.r.observations[0].synthetic.name,"RefinementError");
  const ok=await check(t,release.replace("amount - reserved","reserved"),possible);
  assert.equal(ok.r.closed,undefined);
  const reads=await check(t,meter,[...impossible,...impossible]);
  assert.equal(reads.r.closed.state,"Running");
  assert.deepEqual(reads.r.observations.map(x=>x.synthetic.event.kind),
    ["Meter.sample::Reading","Meter.sample::TimedOut"]);
  const timely=await check(t,meter.replace("on Meter.sample::{Reading | TimedOut}",
    "on Meter.sample::Reading => enter Closed(1)\n    on Meter.sample::TimedOut"),[...possible,...impossible]);
  assert.equal(timely.r.closed,undefined);
});

test("integer increments can overshoot. Distinguish an open question from a successful exit",async t=>{
  const totals={failed:0,finished:0,blocked:0};
  for (const n of [3,4,5,6]) for (const increment of [1,2,3]) {
    const source=ticks.replaceAll("40",String(n)).replace("elapsed + 1","elapsed + "+increment);
    const stuck=n%increment===0;
    const {r,file}=await check(t,source,stuck?impossible:possible);
    const final=await run(file,Math.ceil(n/increment)+1);
    assert.equal(final.tag,stuck?"Waiting":"Closed");
    totals[stuck?"failed":"finished"]++;
    if (r.closed) {
      totals.blocked++;
      assert.ok(stuck);
      if (increment>1) {
        assert.deepEqual(r.closed.residues,[{field:"saved.elapsed",modulus:increment,remainder:0}]);
        assert.ok(checkedClosure(r,r.digest));
        r.closed.residues[0].modulus++;
        assert.equal(checkedClosure(r,r.digest),undefined);
      }
    }
  }
  assert.deepEqual(totals,{failed:8,finished:4,blocked:8});
});

const thirds=ticks.replaceAll("40","6").replace("elapsed + 1","elapsed + 3");

test("discover a computed stride, either direction, and an offset from launch",async t=>{
  const lines=r=>blockedExitLines({currentInduction:{status:"proved",digest:r.digest},openingExits:r}).join("\n");
  const shifted=thirds.replace("elapsed: 0","elapsed: budget")
    .replace(">= 6",">= budget + 6").replace("6 - s.elapsed","budget + 6 - s.elapsed");
  const offset=await check(t,shifted,impossible);
  assert.deepEqual(offset.r.closed.residues,[{field:"saved.elapsed",start:"start.budget",modulus:3,remainder:0}]);
  assert.deepEqual(await run(offset.file,3),{tag:"Waiting",value:{elapsed:17}});
  assert.match(lines(offset.r),/Waiting.elapsed − start.budget stays a multiple of 3/);
  const miss=await check(t,shifted.replaceAll("budget + 6","budget + 5"),possible);
  assert.equal(miss.r.closed,undefined);
  assert.equal(lines(miss.r),"");
  assert.deepEqual(await run(miss.file,3),{tag:"Closed",value:-11});
  const negative=thirds.replace("elapsed: 0","elapsed: 0 - 5").replace(">= 6",">= 4").replace("6 - s","4 - s");
  const down=thirds.replace("elapsed: 0","elapsed: 5").replace(">= 6","<= 0 - 4")
    .replace("6 - s","0 - 4 - s").replace("elapsed + 3","elapsed - 3");
  for (const [source,end,remainder] of [[negative,4,1],[down,-4,2]]) {
    const {file,r}=await check(t,source,impossible);
    assert.deepEqual(r.closed.residues,[{field:"saved.elapsed",modulus:3,remainder}]);
    assert.deepEqual(await run(file,4),{tag:"Waiting",value:{elapsed:end}});
    assert.ok(lines(r).includes(remainder+" plus a multiple of 3"));
  }
  const computed=thirds.replace(">= 6",">= 100000300").replace("6 - s","100000300 - s")
    .replace("elapsed + 3","elapsed + (1000000 + 3)");
  const big=await check(t,computed,impossible);
  assert.equal(big.r.closed.residues[0].modulus,1000003);
  assert.deepEqual(await run(big.file,101),{tag:"Waiting",value:{elapsed:100000300}});
});

test("every reset and every other incoming route must preserve the class",async t=>{
  const reset=n=>thirds.replace("version 1","version 1\nevent { Jump }")
    .replace("on Tick","on Jump => enter Waiting { elapsed: "+n+" }\n    on Tick");
  const aligned=await check(t,reset(3),impossible);
  assert.ok(aligned.r.closed);
  assert.deepEqual(await run(aligned.file,2,true),{tag:"Waiting",value:{elapsed:6}});
  const other=await check(t,reset(1),possible);
  assert.equal(other.r.closed,undefined);
  assert.deepEqual(await run(other.file,3,true),{tag:"Closed",value:-11});
  const extra=thirds.replace("version 1","version 1\nevent { Jump }").replace("terminal Closed(Int)",
    "Other { elapsed: Int }\n  terminal Closed(Int)").replace("on Tick","ignore Jump\n    on Tick")
    .replace(/\n}$/, "\n  state Other(z) { on Jump => enter Waiting { elapsed: z.elapsed } }\n}");
  assert.equal((await check(t,extra,possible)).r.closed,undefined);
  assert.ok((await check(t,extra.replace("elapsed: z.elapsed","elapsed: 3"),impossible)).r.closed);
});

test("look through idle steps but keep a changing branch of the same self handler",async t=>{
  const extra=step=>thirds.replace("version 1","version 1\nevent { Jump }")
    .replace("on Tick","on Jump => "+step+"\n    on Tick");
  const idle=await check(t,extra("stay Waiting { elapsed: s.elapsed + 0 }"),impossible);
  assert.equal(idle.r.closed.state,"Waiting");
  assert.deepEqual(await run(idle.file,3,true),{tag:"Waiting",value:{elapsed:6}});
  const two=extra("{ if s.elapsed < 3 { enter Waiting { elapsed: s.elapsed + 4 } } "+
    "else { enter Waiting { elapsed: s.elapsed } } }").replace("elapsed + 3","elapsed + 2");
  const mixed=await check(t,two,impossible);
  assert.equal(mixed.r.closed.residues[0].modulus,2);
  assert.deepEqual(await run(mixed.file,2,true),{tag:"Waiting",value:{elapsed:6}});
  const escape=await check(t,two.replace("elapsed + 4","elapsed + 5"),possible);
  assert.equal(escape.r.closed,undefined);
  assert.deepEqual(await run(escape.file,2,true),{tag:"Closed",value:-11});
});

test("look past a changing flag without merging independent last changes",async t=>{
  const extra=thirds.replace("version 1","version 1\nevent { Jump }")
    .replace("elapsed: Int","elapsed: Int, flag: Bool")
    .replace("elapsed: 0","elapsed: 0, flag: false")
    .replace("elapsed + 3","elapsed + 3, flag: s.flag")
    .replace("on Tick","on Jump => stay Waiting { elapsed: s.elapsed, flag: !s.flag }\n    on Tick");
  const stuck=await check(t,extra,impossible);
  assert.deepEqual(stuck.r.closed.residues,[{field:"saved.elapsed",modulus:3,remainder:0}]);
  assert.deepEqual(await run(stuck.file,3,true),{tag:"Waiting",value:{elapsed:6,flag:true}});
  const {q,plan}=query(stuck.file);
  // With no room for extra witnesses, fall back to the weaker query.
  const smaller=exitQuery(plan,"Waiting",q.script.length-1);
  assert.deepEqual(solve(smaller.script,limits).split("\n"),possible);

  // The same Tick handler changes elapsed only below 6, when it writes
  // 0 to flag. Another Tick at 6 sets flag to 2. Merging the witnesses
  // or equating both outputs with each step would hide the real exit.
  const split=extra.replace("flag: Bool","flag: Int").replace("flag: false","flag: 0")
    .replace("flag: s.flag","flag: 0")
    .replace("stay Waiting { elapsed: s.elapsed, flag: !s.flag }","enter Closed(budget / (budget - budget))")
    .replace("let left = 6 - s.elapsed\n        enter Closed(budget / left)",
      "if s.flag > 0 { enter Closed(1) } else { enter Waiting { elapsed: s.elapsed, flag: 2 } }");
  const open=await check(t,split,[...impossible,...possible]);
  assert.equal(open.r.closed,undefined);
  assert.deepEqual(query(open.file).q.residues.map(f=>f.modulus),[3,2]);
  assert.deepEqual(await run(open.file,3),{tag:"Waiting",value:{elapsed:6,flag:2}});
  assert.deepEqual(await run(open.file,4),{tag:"Closed",value:1});
});

test("both outcomes of an actual read preserve the same counter or allow a real exit",async t=>{
  for (const stride of [3,4]) {
    const source=meter.replace("count >= 40","count >= 6").replace("40 - s.count","6 - s.count")
      .replace("count + 1","count + "+stride);
    const expected=stride===3?impossible:possible;
    const {file,r}=await check(t,source,[...expected,...expected]);
    assert.equal(!!r.closed,stride===3);
    const {bindings:{surveyMachine:m}}=await compile(gamma,file);
    let now=0;
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"read",nowMs:()=>now});
    try {
      for (const last of ["Reading","TimedOut"]) {
        db.createInstance(m,last,{});
        for (const [i,tag] of ["Reading","TimedOut",last].entries()) {
          const [c]=db.claimPendingOutbox(last,now,m.protocol.command);
          if (tag==="TimedOut") now+=c.timeoutMs;
          const reply=()=>db.dispatchEvent(m,last,{kind:c.kind+"::"+tag,attemptId:c.attemptId,claimGen:c.claimGen});
          if (i===2 && stride===3) {
            assert.throws(reply,ArithmeticError);
            assert.ok(db.ownsClaim(c));
          } else assert.ok(reply().accepted);
        }
        assert.deepEqual(db.getState(last).state,stride===3?{tag:"Running",value:{count:6}}:{tag:"Closed",value:-120});
      }
    } finally { db.close(); }
  }
});

test("the same ticket survives launch, and two distinct literal tickets stay distinct",async t=>{
  const station=`module Clearance
version 1
states v1 { Waiting(String) terminal Closed(Int) }
machine Clearance(ticket: String) {
  init() => enter Waiting(ticket)
  state Waiting(saved) after 31d => End {
    on End => {
      if saved != ticket {
        enter Closed(1)
      } else {
        enter Closed(11 / 0)
      }
    }
  }
}`;
  const same=await check(t,station,[...inactive,...impossible]);
  assert.equal(same.r.closed.state,"Waiting");
  const [{launch,synthetic}]=same.r.observations;
  assert.equal(synthetic.state.value,launch.init.ticket);
  assert.equal(typeof launch.init.ticket,"string");
  const changed=station.replace("Waiting(ticket)",'Waiting("rush")');
  assert.equal((await check(t,changed,[...possible,...impossible])).r.closed,undefined);
  const words=changed.replace("ticket: String","").replace("saved != ticket",'saved == "normal"');
  const wrong=await check(t,words,[...inactive,...impossible]);
  assert.equal(wrong.r.observations[0].synthetic.state.value,"rush");
  const fixed=words.replace('Waiting("rush")','Waiting("normal")');
  assert.equal((await check(t,fixed,[...possible,...inactive])).r.closed,undefined);
  const joined=fixture(t,station.replace("Waiting(ticket)",'Waiting(ticket + "x")'));
  assert.equal((await blockedExits(gamma,joined.file)).status,"unverified");
});

function query(file,change=()=>{}) {
  const plan=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
  plan.digest=hash(plan.source);
  change(plan);
  checkDecisions(plan);
  return {plan,q:exitQuery(plan,"Waiting",limits.bytes)};
}

test("recheck induction independently of the exit path in each representation",t=>{
  const {file}=fixture(t,thirds);
  const {q}=query(file);
  for (const side of ["source","projection"]) {
    const label=side+"ResidueLoss";
    assert.equal(solve(q.preamble+"(assert "+label+")\n(check-sat)\n",limits),"unsat");
    const obligation=q.script.split("\n").find(s=>s.startsWith("(define-fun "+label));
    for (const altered of [obligation.replace("(mod 0 3)","(mod 1 3)"),
      obligation.replace(/\(not \(= \(mod ([gt]\w+) 3\)/,"(not (= (mod (+ $1 1) 3)")]) {
      assert.notEqual(altered,obligation);
      const want=impossible.with(side==="source"?1:3,"sat");
      assert.deepEqual(solve(q.script.replace(obligation,altered),limits).split("\n"),want);
    }
  }
  for (const edit of [
    p=>p.guardSource[0].tree.no.saved[1][0][1][2]=1,
    p=>p.handlers[1].routes[1].updates["saved.elapsed"]="(+ "+p.handlers[1].vars["saved.elapsed"]+" 1)",
    p=>p.assignmentSource.straight[0].tree.saved[1][0][1]=1,
    p=>p.handlers[0].routes[0].updates["saved.elapsed"]="1",
    p=>delete p.handlers[1].routes[1].updates["saved.elapsed"],
    p=>delete p.handlers[0].routes[0].updates["saved.elapsed"]
  ]) {
    const {q:bad}=query(file,edit);
    assert.deepEqual(bad.residues,[]);
    assert.notDeepEqual(solve(bad.script,limits).split("\n"),impossible);
  }
});

test("a vacuous check, a missing route or a different build cannot certify a blocked exit",async t=>{
  const fixed=fixture(t,ticks.replace("budget / left","budget / 40"));
  const scalar=query(fixed.file,p=>p.handlers[1].sites[1].safe="false");
  assert.deepEqual(solve(scalar.q.script,limits).split("\n"),["sat","sat","sat","unsat","sat"]);
  const source=query(fixed.file,p=>p.guardSource[0].tree.yes.saved=["/","budget",0]);
  assert.deepEqual(solve(source.q.script,limits).split("\n"),["sat","unsat","sat","sat","sat"]);
  const bad=fixture(t,ticks);
  const {plan,q}=query(bad.file);
  plan.handlers[1].routes.pop();
  assert.throws(()=>exitQuery(plan,"Waiting",limits.bytes),CoverageError);
  const stale=await blockedExits(gamma,fixed.file,plan.digest);
  assert.equal(stale.status,"unverified");
  assert.equal(stale.closed,undefined);
  const {bindings:{installmentsMachine:m}}=await compile(gamma,fixed.file);
  assert.throws(()=>example(m,q.exits[0],q.preamble,limits),/generated decision accepted/);
});

test("the conclusion needs all exits, obligations and generated checks from this build",async t=>{
  const {r}=await check(t,meter,[...impossible,...impossible]);
  assert.equal(checkedClosure(r,r.digest).active.length,2);
  assert.equal(checkedClosure(r,"0".repeat(64)),undefined);
  for (const edit of [
    x=>x.rows.pop(), x=>x.proof.expected[1]="sat", x=>x.proof.digest="0".repeat(64),
    x=>delete x.closed, x=>x.observations.pop(), x=>x.observations[0].launch.state.tag="Other",
    x=>x.observations[0].synthetic.event.kind="Other", x=>delete x.evidence
  ]) {
    const changed=structuredClone(r);
    edit(changed);
    assert.equal(checkedClosure(changed,r.digest),undefined);
  }
});

test("review distinguishes a proof without a long replay, a repair and an observed rollback",t=>{
  const investigate=source=>{
    const {dir,file}=fixture(t,source);
    const r=invoke(dir,gamma,["review",file,"--brief","--out","archive"]);
    const report=JSON.parse(readFileSync(join(dir,"archive","report.json")));
    return {exit:r.status,text:r.stdout,...report};
  };
  const million=ticks.replaceAll("40","1000000");
  const stuck=investigate(million);
  assert.deepEqual([stuck.exit,stuck.status],[1,"review"]);
  assert.match(stuck.text,/no successful decision can leave Waiting/);
  assert.match(stuck.text,/hypothetical/);
  assert.equal(stuck.evidence.currentExpressions.firstFailure,undefined);
  assert.equal(stuck.evidence.openingExits.observations[0].synthetic.state.value.elapsed,1000000);
  const fixed=investigate(million.replace("budget / left","budget / s.elapsed"));
  assert.deepEqual([fixed.exit,fixed.status],[0,"analyzed"]);
  assert.doesNotMatch(fixed.text,/no successful decision/);
  const rollback=investigate(release);
  assert.deepEqual([rollback.exit,rollback.status],[1,"failed"]);
  assert.match(rollback.text,/no successful decision can leave Locked/);
  assert.match(rollback.text,/received 0/);
  assert.doesNotMatch(rollback.text,/Proved · Ledger.release.value.units/);
  assert.equal(rollback.evidence.currentExpressions.firstFailure.replayed,true);
});

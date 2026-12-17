// Check complete rules against actual SQLite decisions and independent
// owner answers, including inputs absent from the generated examples.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {ArithmeticError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {labeledCases} from "../../compiler/bin/model/decision-formula-text.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {conditionTerm,matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";
import {checkedTables,replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {tableLines} from "../../compiler/bin/model/reply-table-text.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=name=>readFileSync(resolve(import.meta.dirname,"..",name),"utf8");
const bits=[false,true], max=Number.MAX_SAFE_INTEGER;

async function fixture(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-formulas-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file),p=await enforcedProgram(gamma,file);
  let now=0,next=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"separate",nowMs:()=>now});
  t.after(()=>db.close());
  const replies=async()=>{
    const report=await replyTables(gamma,file,plan.digest,plan,dir);
    assert.equal(report.status,"analyzed",report.error);
    const entries=checkedTables(JSON.parse(JSON.stringify(report)),plan.digest).flatMap(c=>c.entries);
    return {cells:event=>{
      const e=entries.find(e=>e.event===event);
      assert(e,"Missing table for "+event);
      return e.cells;
    },text:tableLines(report,plan.digest).join("\n")};
  };
  const events=async()=>eventRules(gamma,file,plan.digest,dir);
  function start(args) {
    now=0;
    const id="independent-"+(++next);
    db.createInstance(p.machine,id,args);
    const state=()=>db.getState(id).state;
    const claim=()=>db.claimPendingOutbox(id,now,p.machine.protocol.command);
    function send(kind,payload,command,at=now) {
      now=at;
      const event={kind,payload,...command && {attemptId:command.attemptId,claimGen:command.claimGen}};
      assert(db.dispatchEvent(p.machine,id,event).accepted);
      return state();
    }
    function check(cells,kind,payload,command,at=now) {
      const vars={input:payload,saved:state().value,start:args,now:at};
      const matches=cells.filter(c=>!c.condition || matchesCondition(c.condition,vars));
      assert.equal(matches.length,1);
      const [cell]=matches;
      const result=send(kind,payload,command,at);
      assert.equal(result.tag,cell.to??cell.state);
      return {cell,shown:p.views.v1(result)};
    }
    return {state,claim,send,check};
  }
  return {plan,replies,events,start};
}

test("a threshold edit changes the score rule, and changing only the proposal fails proof",async t=>{
  const source=read("auto-holdout/fresh/conference/app.gamma");
  for (const oral of [9,8]) {
    const {plan,events,start}=await fixture(t,source.replace("total >= 9","total >= "+oral));
    const report=await events();
    const row=checkedRules(report,plan.digest).find(r=>r.state==="OneReport" && r.event==="Review");
    const {cells}=row.claim;
    const h=plan.handlers.find(h=>h.from==="OneReport" && h.event==="Review");
    const altered=structuredClone(cells);
    const rule=altered.find(c=>c.to==="Oral").condition.rule;
    assert.equal(rule.at(-1)[2],oral);
    rule.at(-1)[2]--;
    assert.throws(()=>proveCases(plan,h,altered),/Incomplete or conflicting/);
    for (let a=1;a<=5;a++) for (const b of [0,1,2,3,4,5,6,max])
      for (const first of bits) for (const second of bits) for (const reviewer of ["author","first","new"]) {
        const run=start({author:"author"});
        run.send("Review",{reviewer:"first",score:a,expert:first});
        const {cell}=run.check(cells,"Review",{reviewer,score:b,expert:second});
        const want=reviewer!=="new" || b<1 || b>5 ? "OneReport" :
          Math.min(a,b)<3 || a+b<7 || !first && !second ? "Declined" : a+b>=oral ? "Oral" : "Poster";
        assert.equal(cell.to,want);
      }
  }
});

test("the seed changes the moisture cutoff, and a different lot takes precedence",async t=>{
  const {replies,start}=await fixture(t,read("grain/main.gamma"));
  const {cells,text}=await replies(),event="Lab.test::Measured";
  assert.match(text,/input\.tenths ≤ \(120 if start\.seed, else 140\)/);
  for (const seed of bits) for (const lot of ["A","B"]) for (const kg of [1,44000])
    for (const tenths of [0,119,120,121,139,140,141,1000]) {
      const run=start({lot:"A",bin:"west",seed,kg});
      const {cell,shown}=run.check(cells(event),event,{lot,tenths},run.claim()[0]);
      const want=lot!=="A" ? "Hold" : tenths>(seed?120:140) ? "Dry" : "Reserving";
      assert.equal(cell.state,want);
      assert.equal(cell.value,shown.status);
      if (want==="Reserving") assert.equal(run.claim()[0].payload.spaces,Math.ceil(kg/100));
    }
});

test("both cue orders, both shift boundaries, missing payloads and the exact deadline",async t=>{
  const {plan,replies,start}=await fixture(t,read("auto-holdout/field/subtitle/app.gamma"));
  const {cells,text}=await replies();
  assert.match(text,/saved\.other is absent/);
  const args={cut:"c",english:"en",french:"fr"};
  for (const first of ["english","french"]) {
    const second=first==="english" ? "french" : "english";
    const event=k=>"Catalog.locate."+k+"::Found";
    const h=plan.handlers.find(h=>h.event===event(second));
    const present=cells(event(second)).find(c=>c.state==="Queued").condition;
    // Moving the payload test above the presence check is unsafe even
    // when their conjunction would be equivalent in a total logic.
    const broken=structuredClone(present);
    broken.rule.reverse();
    assert.throws(()=>conditionTerm(h,broken,plan.strings),/decision formula/);
    for (const delta of [-121,-120,-119,0,119,120,121]) for (const at of [11999,12000])
      for (const mistake of ["","cut","file"]) {
        const run=start(args),claims=run.claim();
        function answer(key,position,wrong="",now=0) {
          const payload={at:position,cut:"c",file:args[key]};
          if (wrong) payload[wrong]="different";
          const cmd=claims.find(x=>x.kind==="Catalog.locate."+key);
          const {cell,shown}=run.check(cells(event(key)),event(key),payload,cmd,now);
          assert.equal(cell.value,shown);
          return cell.state;
        }
        assert.equal(answer(first,500),"Checking");
        const ok=!mistake && at<12000 && Math.abs(delta)<=120;
        assert.equal(answer(second,500+delta,mistake,at),ok?"Queued":"Held");
        if (ok) assert.equal(run.claim()[0].payload.shift,second==="english"?delta:-delta || 0);
      }
  }
});

test("the smallest capacity and the last complete six-pack decide the phase",async t=>{
  const {replies,start}=await fixture(t,read("auto-holdout/supply/app.gamma"));
  const {cells,text}=await replies(),event="Pool.space::Measured";
  assert.match(text,/trunc\(min\(start\.order\.maximum/);
  for (const stock of [0,8,9,13,14,19,20,max]) for (const space of [0,5,6,11,12,max])
    for (const depot of ["south","elsewhere"]) for (const minimum of [1,6,7,12]) {
      const order={origin:"north",destination:"south",minimum,maximum:17};
      const run=start({order,transfer:"transfer"});
      run.send("Pool.stock::Counted",{crates:stock,depot:"north",revision:"r1"},run.claim()[0]);
      const {cell,shown}=run.check(cells(event),event,{depot,crates:space,revision:"r2"},run.claim()[0]);
      const units=[12,6,0].find(n=>stock>=8+n && space>=n)??0;
      const wanted=depot==="south" && units>=minimum;
      assert.equal(shown.phase,wanted?"scan":"stopped");
      assert.equal(cell.value,shown.phase);
      if (wanted) assert.equal(shown.units,units);
    }
});

const totals=`module Totals version 1
event { Add { a: Int, b: Int, skip: Bool } }
states v1 { Waiting terminal Skipped terminal Debt terminal Clear terminal Credit }
machine Totals(owner: String) {
  init() => { enter Waiting }
  state Waiting {
    on Add(p) => {
      if p.skip { enter Skipped }
      else {
        let units = (p.a + p.b) / 3
        if units == 0 { enter Clear }
        else { if units > 0 { enter Credit } else { enter Debt } }
      }
    }
  }
}
view v1 -> String {
  Waiting => "wait"
  Skipped => "skip"
  Clear => "zero"
  Credit => "plus"
  Debt => "minus"
}`;

test("negative division truncates toward zero and a rounded intermediate cannot select a cell",async t=>{
  const {plan,start,events}=await fixture(t,totals);
  const report=await events(),[row]=checkedRules(report,plan.digest);
  assert(row,report.rows[0].reason);
  const {cells}=row.claim;
  for (const a of [max,max-1,4,1,0,-1,-4,1-max,-max]) for (const b of [-max,-1,0,1,max])
    for (const skip of bits) {
      const run=start({owner:"o"}),payload={a,b,skip};
      const sum=BigInt(a)+BigInt(b);
      if (!skip && (sum>BigInt(max) || sum< -BigInt(max))) {
        assert.throws(()=>run.send("Add",payload),ArithmeticError);
        assert.equal(run.state().tag,"Waiting");
        assert(cells.every(c=>!matchesCondition(c.condition,{input:payload})));
      } else {
        const {cell}=run.check(cells,"Add",payload);
        assert.equal(cell.to,skip?"Skipped":sum>=3n?"Credit":sum<=-3n?"Debt":"Clear");
      }
    }
  const invalid={input:{a:max+1,b:0,skip:false}};
  assert(cells.every(c=>!matchesCondition(c.condition,invalid)));
  const other=await fixture(t,totals.replace(" / 3"," / p.b"));
  const open=await other.events();
  assert.equal(open.rows[0].status,"open");
  assert.deepEqual(checkedRules(open,other.plan.digest),[]);
});

test("a numeric atom cannot stand in for text and nested quotients keep a linear query",()=>{
  const h={shape:{input:"String",saved:"Int"},slots:{},vars:{input:"x0",saved:"x1"}};
  const text=["field","input","string"],number=["field","saved","number"];
  for (const expr of [["=",text,0],["<",text,"x"],["=",["field","input","number"],0],
    [">",["/",number,0],0],["=",["field","input","string"],"missing"]])
    assert.throws(()=>conditionTerm(h,{rule:[expr]},["x"]),/decision formula/);
  let q=number;
  for (let i=0;i<20;i++) q=["/",q,3];
  const condition={rule:[["=",q,0]]};
  assert(conditionTerm(h,condition,[]).length<2000);
  assert(matchesCondition(condition,{saved:-1}));
  assert(!matchesCondition(condition,{saved:max}));
});

test("only exact complements may drop the preceding tests from the displayed rule",()=>{
  const a=["field","input.a","boolean"],b=["field","input.b","boolean"];
  const cases=rules=>rules.map((rule,i)=>({to:i,condition:{rule}}));
  const fallback=cases([[a,b],[a,["not",b]],[["not",a],b],[["not",a],["not",b]]]);
  assert.deepEqual(labeledCases(fallback).map(([,label])=>label),[
    "if input.a and input.b","if input.a and not input.b",
    "if not input.a and input.b","if not input.a and not input.b"
  ]);
  const pair=cases([[["not",a]],[a]]);
  assert.deepEqual(labeledCases(pair),[[pair[1],"if input.a"],[pair[0],"otherwise"]]);
});

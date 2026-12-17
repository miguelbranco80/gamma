import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {fixture,gamma} from "./choice-cases.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventJobs,eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {valueText} from "../../compiler/bin/model/event-rule-text.mjs";
import {valueAt} from "../../compiler/bin/model/event-values.mjs";
import {optionsMatch} from "../../compiler/bin/model/event-options.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {matchesCondition} from "../../compiler/bin/model/reply-conditions.mjs";

const source=`module Rack
version 1
type Item { item_code: String, units: Nat }
event {
  Put { item: Item, accept: Bool }
  Reset { all: Bool }
  Take
  Order { confirm: Bool }
  Close
}
external Depot {
  send reserve(item: Option<Item>, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
states v1 { Open(Option<Item>) Pending(Option<Item>) terminal Packed(Item) terminal Closed }
machine Rack() uses Depot {
  init() => enter Open(None)
  state Open(current) {
    on Close => enter Closed
    on Put(p) => {
      if p.accept { stay Open(Some(p.item)) } else { stay Open(current) }
    }
    on Reset(p) => {
      if p.all { stay Open(None) } else { stay Open(current) }
    }
    on Take => {
      match current {
        None => stay Open(current)
        Some(x) => enter Packed(x)
      }
    }
    on Order(p) => {
      if p.confirm {
        send Depot.reserve(current, timeout: 1s)
        enter Pending(current)
      } else { stay Open(current) }
    }
  }
  state Pending(item) {
    ignore Put
    ignore Reset
    ignore Take
    ignore Order
    on Close => enter Closed
    on Depot.reserve::{Ok | TimedOut | UncertainCrash} => enter Closed
  }
}`;

async function inspect(t,text=source) {
  const {file,dir}=fixture(t,text);
  const plan=inductionPlan(gamma,file);
  const report=await eventRules(gamma,file,plan.digest,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedRules(JSON.parse(JSON.stringify(report)),plan.digest);
  for (const {proof} of rows) {
    const path=join(dir,proof.file);
    assert.equal(hash(readFileSync(path)),proof.digest);
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
    assert.equal(proof.expected.at(-1),"unsat");
  }
  const claim=name=>rows.find(r=>r.event===name).claim;
  const handler=name=>eventJobs(plan).find(h=>h.event===name);
  const {bindings}=await compile(gamma,file);
  const machine=Object.values(bindings).find(m=>m?.step && m?.protocol);
  return {file,plan,report,rows,claim,handler,machine};
}

function cell(c,vars) {
  const cases=c.cells.filter(x=>!x.condition || matchesCondition(x.condition,vars));
  assert.equal(cases.length,1);
  return cases[0];
}

function calculated(cell,field,vars) {
  const {value}=cell.values.find(v=>v.field===field);
  assert.ok(value.formula,field);
  return valueAt(value,vars);
}

const none={tag:"None"}, some=value=>({tag:"Some",value});
const first={itemCode:"old",units:3}, next={itemCode:"new",units:8};

test("replace, preserve, empty and consume an optional record, including cancellation before dispatch",async t=>{
  const {claim,machine,rows}=await inspect(t);
  assert.deepEqual(rows.map(r=>r.event),["Put","Reset","Take","Order"]);
  assert.ok(rows.every(r=>r.complete && r.claim.cells.every(c=>!c.unknown.length)));
  assert.deepEqual(claim("Put").cells[0].options,[{field:"saved",kind:"some",from:"input.item",
    leaves:[[".item_code","String"],[".units","Nat"]]}]);
  assert.deepEqual(claim("Reset").cells[0].options,[{field:"saved",kind:"none"}]);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>110});
  const calls=[];
  try {
    const runner=createRunner(machine,db,{execSend(x){calls.push(x);return {tag:"Ok"};}});
    let n=0;
    for (const old of [false,true]) for (const accept of [false,true])
      for (const reset of [false,true]) for (const order of [false,true]) {
        const id="label-"+(++n);
        const send=(kind,payload)=>runner.dispatch(id,{kind,...payload && {payload}});
        const state=()=>runner.getState(id).state;
        runner.create(id,{});
        if (old) send("Put",{item:first,accept:true});
        const prior=old ? some(first) : none;
        const p={item:next,accept};
        const put=cell(claim("Put"),{saved:prior,input:p});
        send("Put",p);
        const saved=accept ? some(next) : prior;
        assert.deepEqual(state(),{tag:"Open",value:saved});
        assert.ok(optionsMatch(put,{saved:prior,input:p},{saved:state().value}));
        send("Reset",{all:reset});
        const held=reset ? none : saved;
        assert.deepEqual(state().value,held);
        if (!order) {
          const take=cell(claim("Take"),{saved:held});
          send("Take");
          const result=held.tag==="Some" ? {tag:"Packed",value:held.value} : {tag:"Open",value:none};
          assert.deepEqual(state(),result);
          assert.equal(take.to,result.tag);
          continue;
        }
        const submit=cell(claim("Order"),{saved:held,input:{confirm:true}});
        send("Order",{confirm:true});
        const request=()=>db.db.prepare("SELECT * FROM outbox WHERE instance_id=?").get(id);
        const body=JSON.parse(request().payload_json);
        assert.deepEqual(body,{item:held});
        assert.equal(request().status,"Pending");
        assert.ok(optionsMatch(submit,{saved:held},{saved:state().value,sent:body}));
        send("Close");
        await runner.pump(id);
        assert.equal(request().status,"Cancelled");
      }
    assert.deepEqual(calls,[]);
  } finally { db.close(); }
});

test("only explicit matching tags authorize payload equations, even when raw terms coincide",async t=>{
  const {plan,claim,handler}=await inspect(t);
  const take=handler("Take"), cells=claim("Take").cells;
  const noneRoute=structuredClone(take);
  noneRoute.routes[0].updates["saved.#Some.units"]="99";
  proveCases(plan,noneRoute,cells); // no claim on an inactive payload
  noneRoute.routes[0].updates["saved.#isSome"]="true";
  assert.throws(()=>proveCases(plan,noneRoute,cells),/conflicting/);
  const bad=structuredClone(take), swapped=structuredClone(cells);
  [bad.routes[0].when,bad.routes[1].when]=[bad.routes[1].when,bad.routes[0].when];
  [swapped[0].condition,swapped[1].condition]=[swapped[1].condition,swapped[0].condition];
  assert.throws(()=>proveCases(plan,bad,swapped),/conflicting/);
  const put=handler("Put"), order=handler("Order");
  for (const edit of [
    c=>delete c[0].options, c=>c[1].options[0].kind="none",
    c=>c[1].options[0].leaves.pop(),
    c=>c[0].options[0].from="saved.#Some", c=>c[1].options[0].from="input.item"
  ]) {
    const changed=structuredClone(claim("Put").cells);
    edit(changed);
    assert.throws(()=>proveCases(plan,put,changed));
  }
  const broken=structuredClone(order);
  broken.routes[0].sends[0].fields["sent.item.#Some.units"]="7";
  assert.throws(()=>proveCases(plan,broken,claim("Order").cells),/conflicting/);
  const submit=claim("Order").cells[0];
  assert.ok(!optionsMatch(submit,{saved:none},{saved:none,sent:{item:some(first)}}));
  assert.ok(!optionsMatch(submit,{saved:some(first)},{saved:some(first),sent:{item:some(next)}}));
  assert.ok(!optionsMatch(submit,{},{saved:none,sent:{item:none}}));
  const partial=some({itemCode:"missing fields"});
  assert.ok(!optionsMatch(submit,{saved:partial},{saved:partial,sent:{item:partial}}));
  assert.ok(!optionsMatch(submit,{saved:{tag:"Some"}},{saved:{tag:"Some"},sent:{item:{tag:"Some"}}}));
  const readAbsent=structuredClone(order);
  readAbsent.routes[0].sends[0].fields["sent.item.#isSome"]="true";
  const unguarded=structuredClone(claim("Order").cells);
  unguarded[0].options[1]={field:"sent.item",kind:"some",from:"saved.#Some"};
  assert.throws(()=>proveCases(plan,readAbsent,unguarded),/optional/i);
});

test("an incomplete projection never becomes None or evidence of a whole-record copy",async t=>{
  const {file,plan,handler,claim}=await inspect(t);
  const p=await enforcedProgram(gamma,file);
  for (const edit of [
    h=>delete h.vars["saved.#isSome"],h=>delete h.slots["saved.#Some.units"],
    h=>h.slots={},h=>delete h.routes[0].sends[0].slots["sent.item.#isSome"],
    (h,model)=>delete model.states.find(s=>s.tag==="Pending").slots["saved.#Some.units"]
  ]) {
    const model=structuredClone(plan), h=eventJobs(model).find(x=>x.event==="Order");
    edit(h,model);
    assert.throws(()=>eventRule(model,p,h),/optional/i);
  }
  for (const key of ["sent.item.#isSome","sent.item.#Some.units"]) {
    const h=structuredClone(handler("Order"));
    delete h.routes[0].sends[0].fields[key];
    assert.throws(()=>proveCases(plan,h,claim("Order").cells),/optional/i);
    const next=eventRule(plan,p,h).claim.cells[0];
    assert.deepEqual(next.unknown,["sent.item"]);
    assert.ok(!next.options.some(o=>o.field==="sent.item"));
  }
  const changed=source.replace("Some(p.item)","Some(Item { item_code: p.item.item_code, units: p.item.units + 1 })");
  const put=(await inspect(t,changed)).claim("Put").cells[0];
  assert.deepEqual(put.unknown,[]);
  assert.deepEqual(put.options,[{field:"saved",kind:"build",values:[
    {suffix:".item_code",type:"String",value:{key:"input.item.item_code"}},
    {suffix:".units",type:"Nat",value:{key:"input.item.units",delta:1}}
  ]}]);
  const item={itemCode:"run-1",units:7};
  assert.ok(optionsMatch(put,{input:{item}},{saved:some({...item,units:8})}));
  assert.ok(!optionsMatch(put,{input:{item}},{saved:some(item)}));
  const wider=source.replace("event {","type Offer { item_code: String, units: Nat, extra: Option<Nat> }\nevent {")
    .replace("item: Item, accept","item: Offer, accept")
    .replace("Some(p.item)","Some(Item { item_code: p.item.item_code, units: p.item.units })");
  const partial=(await inspect(t,wider)).claim("Put").cells[0];
  assert.deepEqual(partial.unknown,[]);
  assert.deepEqual(partial.options,[{field:"saved",kind:"build",values:[
    {suffix:".item_code",type:"String",value:{key:"input.item.item_code"}},
    {suffix:".units",type:"Nat",value:{key:"input.item.units"}}
  ]}]);
  const input={item:{...item,extra:some(4)}};
  assert.ok(optionsMatch(partial,{input},{saved:some(item)}));
  assert.ok(!optionsMatch(partial,{input},{saved:some(input.item)}));
  assert.ok(!optionsMatch(partial,{input},{saved:some({itemCode:item.itemCode})}));
});

test("an extra empty record is observable despite contributing no scalar fields",async t=>{
  const wider=source.replace("event {","type Empty {}\ntype Offer { item_code: String, units: Nat, extra: Empty }\nevent {")
    .replace("item: Item, accept","item: Offer, accept")
    .replace("Some(p.item)","Some(Item { item_code: p.item.item_code, units: p.item.units })");
  const {file,plan,handler,rows,machine}=await inspect(t,wider);
  const p=await enforcedProgram(gamma,file);
  assert.throws(()=>eventRule(plan,p,handler("Put")),/Empty record/);
  assert.ok(!rows.some(r=>r.event==="Put"));
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>100});
  try {
    const runner=createRunner(machine,db,{execSend(){assert.fail("unexpected command");}});
    const item={...first,extra:{}};
    runner.create("empty",{});
    runner.dispatch("empty",{kind:"Put",payload:{item,accept:true}});
    const saved=runner.getState("empty").state.value;
    assert.deepEqual(saved,some(first));
    assert.notDeepEqual(saved,some(item));
  } finally { db.close(); }
});

test("a changed SQLite option payload invalidates the event report",async t=>{
  const {file}=fixture(t,source);
  const dispatch=SqliteGammaStore.prototype.dispatchEvent;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(machine,id,event,...args) {
    const result=dispatch.call(this,machine,id,event,...args);
    if (event.kind==="Order") this.db.exec("UPDATE outbox SET payload_json='{}'");
    return result;
  });
  const digest=inductionPlan(gamma,file).digest, report=await eventRules(gamma,file,digest);
  assert.equal(report.status,"disagreement");
  assert.deepEqual(checkedRules(report,digest),[]);
});

const held=name=>readFileSync(join(import.meta.dirname,"../auto-holdout",name+".gamma"),"utf8");

test("Stock separates a missing quantity from zero at both the stock and time limits",async t=>{
  const {claim,machine,rows}=await inspect(t,held("measure/app"));
  const stock=claim("Stock"), seen=new Set();
  assert.equal(stock.cells.length,5);
  assert.ok(rows[0].complete);
  let now=100, n=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>now});
  try {
    const runner=createRunner(machine,db,{execSend(){assert.fail("unexpected command");}});
    for (const [pages,copies,duplex] of [[500,1,false],[501,1,false],[1001,2,true],[2000,500,true]]) {
      const start={pages,copies,duplex,job:"report",press:"main"};
      const needed=Math.ceil((duplex?Math.ceil(pages/2):pages)*copies/500);
      for (const at of [90099,90100]) for (const wrong of [{},{job:"other"},{press:"other"}])
        for (const available of [none,some(needed-1),some(needed)]) {
          const id="stock-"+(++n);
          now=100;
          runner.create(id,start);
          now=at;
          const input={job:"report",press:"main",...wrong,available};
          const c=cell(stock,{start,now,saved:90100,input});
          seen.add(c.index);
          const expected=at===90100 ? {tag:"Expired"} : Object.keys(wrong).length || available===none ?
            {tag:"Waiting",value:90100} : available.value<needed ? {tag:"Short"} : {tag:"Ready",value:needed};
          runner.dispatch(id,{kind:"Stock",payload:input});
          assert.equal(c.to,expected.tag);
          if (expected.tag==="Ready") assert.equal(calculated(c,"saved",{start}),needed);
          assert.deepEqual(runner.getState(id).state,expected);
        }
      for (const available of [undefined,{tag:"Some"}]) {
        const vars={now:100,saved:90100,start,input:{job:"report",press:"main",available}};
        assert.ok(stock.cells.every(c=>!matchesCondition(c.condition,vars)));
      }
    }
    assert.equal(seen.size,5);
  } finally { db.close(); }
});

test("Offer keeps or replaces a cut, and Take reads its track only if present",async t=>{
  const {claim,machine,rows}=await inspect(t,held("radio/app"));
  const offer=claim("Offer"), take=claim("Take"), seen=new Set();
  assert.ok(rows.every(r=>r.complete));
  assert.deepEqual(take.cells.find(c=>c.queue).values.find(v=>v.field==="sent.cue.track").value,
    {key:"saved.#Some.track"});
  assert.ok(take.cells.every(c=>!matchesCondition(c.condition,{})));
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>100});
  const start={station:"east",slot:"A",window:30,daytime:true,airTime:5000};
  const old={track:"old",seconds:23,licence:"east",clean:true,canFade:true};
  let n=0;
  try {
    const runner=createRunner(machine,db,{execSend(){assert.fail("unexpected delivery");}});
    for (const saved of [none,some(old)]) for (const seconds of [21,22,23,24,25,26,32,33])
      for (const extra of [{},{licence:"*"},{licence:"west"},{clean:false},{canFade:false}]) {
        const id="radio-"+(++n), cut={...old,track:"new",seconds,...extra};
        runner.create(id,start);
        if (saved.tag==="Some") runner.dispatch(id,{kind:"Offer",payload:{cut:old}});
        const input={cut}, vars={saved,start,input,now:100};
        const c=cell(offer,vars);
        seen.add(c.index);
        const fits=cut.licence!=="west" && cut.clean && seconds>=22 && seconds<=(cut.canFade?32:25);
        const wins=fits && (saved===none || (seconds>25?2*(seconds-25):25-seconds)<2);
        const best=wins ? some(cut) : saved;
        runner.dispatch(id,{kind:"Offer",payload:input});
        assert.deepEqual(runner.getState(id).state,{tag:"Selecting",value:best});
        assert.equal(c.options[0].kind,wins?"some":"copy");
        assert.ok(optionsMatch(c,vars,{saved:best}));
        const next=cell(take,{saved:best,start,now:100});
        runner.dispatch(id,{kind:"Take"});
        const request=db.db.prepare("SELECT * FROM outbox WHERE instance_id=?").get(id);
        if (best===none) {
          assert.equal(next.queue,undefined);
          assert.equal(request,undefined);
          assert.deepEqual(runner.getState(id).state,{tag:"Selecting",value:none});
          continue;
        }
        const cue={station:"east",slot:"A",track:best.value.track,seconds:Math.min(25,best.value.seconds),
          fade:best.value.seconds>25};
        for (const prefix of ["saved.","sent.cue."]) for (const name of ["fade","seconds"]) {
          assert.equal(calculated(next,prefix+name,{saved:best,start}),cue[name]);
          assert.equal(calculated(next,prefix+name,{saved:none,start}),undefined);
        }
        assert.equal(request.kind,next.queue.operation);
        assert.equal(request.safe_until_ms,5000);
        assert.equal(request.timeout_ms,3000);
        assert.deepEqual(JSON.parse(request.payload_json),{cue});
        assert.deepEqual(runner.getState(id).state,{tag:"Sending",value:cue});
      }
    assert.equal(seen.size,4);
  } finally { db.close(); }
});

test("Select stores and queues the same whole offer, with no choice inferred from inactive fields",async t=>{
  const app=held("dispatch/dispatch");
  const {claim,handler,plan,machine}=await inspect(t,app);
  const select=claim("Select"), book=select.cells.find(c=>c.queue);
  assert.deepEqual(book.selection.inputs,["saved.hill","saved.pier"]);
  assert.deepEqual(book.selection.outputs,["saved","sent.quote"]);
  assert.equal(book.selection.leaves.length,7);
  assert.deepEqual(book.unknown,[]);
  const cutoff=book.values.find(v=>v.field==="safeUntil").value;
  assert.deepEqual(cutoff,{date:"minimum",fields:["sent.quote.expires","sent.quote.ready"]});
  assert.equal(valueText(cutoff,"Instant"),"min(sent.quote.expires, sent.quote.ready)");
  assert.equal(valueAt(cutoff,{sent:{quote:{expires:14}}}),undefined);
  const run={artwork:"tree",copies:2}, start={order:"print",due:20200};
  const pier={press:"Pier",run,ticket:"p",cents:7,ready:16000,expires:15000};
  const hill={...pier,press:"Hill",ticket:"h"};
  const cheaper={...hill,cents:6}, earlier={...hill,ready:14000};
  const cases=[
    [],[pier,undefined,pier],[undefined,hill,hill],[pier,hill,pier],[pier,earlier,earlier],
    [pier,cheaper,cheaper],[{...pier,expires:10100},hill,hill],[{...pier,ticket:""}],
    [{...pier,ready:10100}],[{...pier,cents:11}],[{...pier,run:{...run,copies:3}}],
    [pier,cheaper,undefined,true]
  ];
  let now, offers, n=0;
  const calls=[], steps=[];
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>now,
    onTrace(e){if (e.eventKind==="Select") steps.push(e);}});
  try {
    const runner=createRunner(machine,db,{execSend({kind,payload}) {
      calls.push({kind,payload});
      if (kind==="Press.book") return {tag:"Gone"};
      const value=offers[kind.split(".").at(-1)];
      return value ? {tag:"Offered",value} : {tag:"Busy"};
    }});
    for (const [p,h,winner,delay] of cases) {
      const id="choose-"+(++n);
      now=100;
      offers={pier:p,hill:h};
      calls.length=steps.length=0;
      runner.create(id,{...start,run,budget:10});
      if (!delay) await runner.pump(id);
      const saved=runner.getState(id).state.value;
      now=10100;
      const c=cell(select,{start,saved,now});
      await runner.pump(id);
      assert.equal(c.to,winner?"Booking":"NoOffer");
      assert.equal(steps.length,1);
      assert.equal(steps[0].stateTag,c.to);
      const sends=calls.filter(x=>x.kind==="Press.book");
      assert.deepEqual(sends.map(x=>x.payload),winner?[{order:"print",quote:winner}]:[]);
      if (winner) {
        const expected=Math.min(winner.expires,winner.ready);
        assert.equal(valueAt(cutoff,{sent:sends[0].payload}),expected);
        assert.equal(db.db.prepare("SELECT safe_until_ms AS ms FROM outbox WHERE instance_id=? AND kind='Press.book'").get(id).ms,expected);
        assert.deepEqual(steps[0].stateValue,winner);
        assert.ok(optionsMatch(c,{saved},{saved:steps[0].stateValue,sent:sends[0].payload}));
      }
      if (delay) {
        const rows=db.db.prepare("SELECT status FROM outbox WHERE instance_id=?").all(id);
        assert.deepEqual(rows.map(r=>r.status),["Cancelled","Cancelled"]);
        assert.deepEqual(calls,[]);
      }
    }
  } finally { db.close(); }
  const output={saved:pier,sent:{quote:pier}}, saved={pier:some(pier),hill:some(hill)};
  assert.ok(!optionsMatch(book,{saved:{pier:none,hill:none}},output));
  assert.ok(!optionsMatch(book,{saved},{saved:pier,sent:{quote:hill}}));
  const {ticket,...partial}=pier;
  assert.ok(!optionsMatch(book,{saved:{pier:some(partial),hill:none}},{saved:partial,sent:{quote:partial}}));
  const h=structuredClone(handler("Select"));
  const fields=h.routes[book.index].sends[0].fields;
  fields["sent.quote.ticket"]=h.vars["saved.hill.#Some.ticket"];
  assert.throws(()=>proveCases(plan,h,select.cells),/conflicting/);
  delete fields["sent.quote.ticket"];
  assert.throws(()=>proveCases(plan,h,select.cells),/selection/);
  const replacement=app.replace("enter Booking(winner)","enter Booking(winner with { cents: winner.cents + 1 })");
  const changed=(await inspect(t,replacement)).claim("Select").cells.find(c=>c.queue);
  assert.equal(changed.selection,undefined);
  assert.ok(changed.unknown.includes("saved.cents") && changed.unknown.includes("sent.quote.cents"));
});

test("a cutoff needs membership, the correct ordering and the full set of dates",async t=>{
  const app=held("dispatch/dispatch"), {plan,handler,claim}=await inspect(t,app);
  const h=handler("Select"), {cells}=claim("Select");
  const named=rows=>rows.find(c=>c.queue).values.find(v=>v.field==="safeUntil").value;
  const sent=h=>h.routes[cells.find(c=>c.queue).index].sends[0];
  const missing=structuredClone(cells);
  named(missing).fields.pop();
  assert.throws(()=>proveCases(plan,h,missing),/Changed outgoing dates/);
  const beforeBoth=structuredClone(h), s=sent(beforeBoth);
  s.safeUntil="(- "+s.safeUntil+" 1)";
  assert.throws(()=>proveCases(plan,beforeBoth,cells),/conflicting/);
  const unsupported=structuredClone(h);
  delete sent(unsupported).fields["sent.quote.ready"];
  assert.throws(()=>proveCases(plan,unsupported,cells),/selection|Missing/);
  for (const [body,expected] of [
    ["if q.expires > q.ready { q.expires } else { q.ready }","maximum"],
    ["q.expires","sent.quote.expires"],["q.ready","sent.quote.ready"]
  ]) {
    const changed=structuredClone(cells);
    named(changed).date=expected;
    assert.throws(()=>proveCases(plan,h,changed),/conflicting/);
    const edit=app.replace("if q.expires < q.ready { q.expires } else { q.ready }",body);
    const row=(await inspect(t,edit)).claim("Select");
    assert.equal(named(row.cells).date,expected);
  }
});

test("the actual date of the selected quote must survive a timer claim",async t=>{
  const {file}=fixture(t,held("dispatch/dispatch"));
  const original=SqliteGammaStore.prototype.claimPendingOutbox;
  let changed=0;
  t.mock.method(SqliteGammaStore.prototype,"claimPendingOutbox",function(...args){
    changed+=this.db.prepare("UPDATE outbox SET safe_until_ms=safe_until_ms-1 WHERE kind='Press.book'").run().changes;
    return original.apply(this,args);
  });
  const digest=inductionPlan(gamma,file).digest, report=await eventRules(gamma,file,digest);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRules(report,digest),[]);
});

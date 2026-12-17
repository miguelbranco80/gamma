// Independent public reads keep the state names and thresholds unchanged.
// A correct label can accompany a different measurement or identifier.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {decision} from "../../compiler/bin/model/guided-replay.mjs";
import {replayAssignments} from "../../compiler/bin/model/reply-assignment-run.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {assignmentSummary,checkedAssignments,replyAssignments} from "../../compiler/bin/model/reply-assignments.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=f=>readFileSync(join(import.meta.dirname,f),"utf8");
const tint=read("../tint/tint.gamma"), timing=read("timing/safe.gamma");
const solved=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);

async function inspect(t,text) {
  const {file,dir}=fixture(t,text);
  const plan=inductionPlan(gamma,file),{digest}=plan;
  const tables=await replyTables(gamma,file,digest,plan);
  const run=(projection=plan,hints=tables)=>replyAssignments(gamma,file,digest,projection,hints);
  const report=await replyAssignments(gamma,file,digest,plan,tables,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedAssignments(JSON.parse(JSON.stringify(report)),digest);
  for (const row of rows) {
    const script=readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(script),row.proof.digest);
    const answers=solved(script);
    assert.deepEqual(answers,[...row.claim.cells.map(()=>"sat"),
      ...(row.claim.excluded??[]).map(()=>"unsat"),"unsat"]);
    assert.deepEqual(row.proof.expected,answers);
  }
  return {file,dir,plan,digest,report,tables,rows,run,lines:assignmentSummary(report,digest)};
}

// Only generated public code and the SQLite API. Neither the solver's
// model values nor a comparison to another version supply this oracle.
async function measure(t,file,{daylight=17,shop=43,tolerance=42,kind="Measured"}={}) {
  const {bindings:{tintMachine:m,tintViews:views}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"real",nowMs:()=>10});
  t.after(()=>db.close());
  const id="widget", batch="B-37", chip="pine";
  db.createInstance(m,id,{batch,tolerance});
  db.dispatchEvent(m,id,{kind:"Scan",payload:{chip},eventId:"scan"});
  const [{attemptId,claimGen}]=db.claimPendingOutbox(id,10,m.protocol.command);
  const payload=kind==="Measured" ? {batch,chip,daylight,shop,calibrated:true} : undefined;
  const result=db.dispatchEvent(m,id,{kind:"Meter.read::"+kind,attemptId,claimGen,payload});
  assert.ok(result.accepted);
  const {state}=db.getState(id);
  const board=views.v1(state);
  return [state.tag,board.stage,board.chip.value,board.worst.value];
}

test("independently recheck every exit and change one operand without changing the destination",async t=>{
  const {file,rows,report,digest}=await inspect(t,tint);
  const [measured]=rows;
  assert.equal(rows.length,3);
  assert.deepEqual(assignmentSummary(report,digest,true),[
    "Measuring · Meter.read::Measured → SignOff/Retint · v1.worst = Some(max(input.daylight, input.shop))."
  ]);
  const changed=measured.examples.filter(e=>e.change);
  assert.deepEqual(new Set(changed.map(e=>e.change.path[0])),new Set(["daylight","shop"]));
  for (const e of changed) {
    const base=measured.examples.find(a=>!a.change && a.case===e.case);
    assert.equal(e.state.tag,base.state.tag);
    assert.notEqual(e.prior.value,e.context.batch);
    const inputs=structuredClone(base.inputs);
    inputs.at(-1).event.payload[e.change.path[0]]=e.change.after;
    assert.deepEqual(e.inputs,inputs);
    assert.notEqual(e.views.v1.worst.value,base.views.v1.worst.value);
    const {daylight,shop}=e.inputs.at(-1).event.payload;
    assert.equal(e.views.v1.worst.value,Math.max(daylight,shop));
  }
  assert.deepEqual(await measure(t,file),["Retint","Retint","pine",43]);
  assert.deepEqual(await measure(t,file,{daylight:22,shop:18}),["SignOff","Sign off","pine",22]);
  assert.deepEqual(await measure(t,file,{daylight:0,shop:0}),["SignOff","Sign off","pine",0]);
  const plan=inductionPlan(gamma,file,digest,{events:true});
  const h=plan.handlers.find(h=>h.event===measured.event);
  for (const [field,key] of [["saved.worst","input.daylight"],["saved.chip","start.batch"]]) {
    const bad=structuredClone(measured.claim.cells);
    bad[0].values.find(x=>x.field===field).value={key};
    assert.throws(()=>proveCases(plan,h,bad),/Incomplete or conflicting event rule/);
  }
  assert.throws(()=>proveCases(plan,h,measured.claim.cells.slice(1)),/Incomplete or conflicting event rule/);
});

test("changing the assigned field leaves stage and view-copy metadata unchanged",async t=>{
  const good=await inspect(t,tint);
  const wrong=tint.replace("if sample.worst <=","if larger(r.daylight, r.shop) <=")
    .replace("worst: larger(r.daylight, r.shop)","worst: r.daylight");
  for (const [text,rule,expected] of [
    [wrong,/SignOff\/Retint · v1.worst = Some\(input.daylight\)/,["Retint","Retint","pine",17]],
    [tint.replace("Sample { chip: chip,","Sample { chip: batch,"),/SignOff\/Retint · v1.chip = Some\(start.batch\)/,
      ["Retint","Retint","B-37",43]],
  ]) {
    const {file,plan,lines,rows}=await inspect(t,text);
    assert.deepEqual(plan.viewCopies,good.plan.viewCopies);
    assert.deepEqual(plan.viewConstants,good.plan.viewConstants);
    const tests=r=>r[0].claim.cells.map(({condition,to})=>({condition,to}));
    assert.deepEqual(tests(rows),tests(good.rows));
    assert.match(lines.join("\n"),rule);
    assert.deepEqual(await measure(t,file),expected);
  }
  const missing=await inspect(t,tint.replace("TimedOut} => { enter Retry(chip)","TimedOut} => { enter Retry(batch)"));
  assert.match(missing.lines.join("\n"),/Missing → Retry · v1.chip = Some\(start.batch\)/);
  assert.deepEqual(await measure(t,missing.file,{kind:"Missing"}),["Retry","Try again","B-37",undefined]);
});

test("retire altered proof, assignment, input and public evidence, recheck absent or stale table hints",async t=>{
  const {report,digest,plan,tables,run}=await inspect(t,tint);
  for (const alter of [
    r=>r.claim.cells.pop(),
    r=>r.copies[0][0].some=false,
    r=>r.proof.expected.pop(),
    r=>r.proof.digest+="x",
    r=>r.examples[0].inputs.at(-1).event.claimGen++,
    r=>r.examples[0].views.v1.worst.value++,
  ]) {
    const bad=structuredClone(report);
    alter(bad.rows[0]);
    assert.deepEqual(assignmentSummary(bad,digest),[]);
  }
  assert.deepEqual(checkedAssignments(report,"different source"),[]);
  const stale=await run({...plan,viewOptions:[]});
  assert.equal(stale.status,"unverified");
  assert.deepEqual(checkedAssignments(stale,digest),[]);
  tables.rows[0].samples[0].trace.at(-1).event.kind="wrong";
  for (const hints of [tables,null]) {
    const fresh=await run(plan,hints);
    assert.deepEqual(assignmentSummary(fresh,digest),assignmentSummary(report,digest));
  }
});

test("SQLite stores a different measurement under the correct state tag",async t=>{
  const {file}=fixture(t,tint),plan=inductionPlan(gamma,file);
  const proto=SqliteGammaStore.prototype, persist=proto.persistTransitionInTx;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    const result=persist.apply(this,args);
    const {state}=this.getState(args[0]);
    if (state.tag==="Retint") this.db.prepare("UPDATE envelopes SET state_json=? WHERE id=?")
      .run(JSON.stringify({...state,value:{...state.value,worst:0}}),args[0]);
    return result;
  });
  const report=await replyAssignments(gamma,file,plan.digest,plan);
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/different reply state/);
  assert.deepEqual(checkedAssignments(report,plan.digest),[]);
});

test("a generated view or step that changes just the value cannot serve as a witness",async t=>{
  const {file,rows:[{claim,copies,examples}]}=await inspect(t,tint);
  const p=await enforcedProgram(gamma,file);
  const sample=examples.find(e=>e.state.tag==="Retint");
  let frame;
  const path=sample.inputs.map(input=>{
    const next=decision(p,frame,input);
    frame=next.frame;
    return {input,...next};
  });
  const bad={...p,views:{...p.views,v1:s=>({...p.views.v1(s),worst:{tag:"Some",value:0}})}};
  await assert.rejects(replayAssignments(bad,path,claim,copies,sample.case),
    e=>e instanceof RequestMismatch && /Different public value in v1.worst/.test(e.message));
  const altered=structuredClone(claim);
  altered.cells[sample.case].values.find(v=>v.field==="saved.worst").value={literal:0};
  await assert.rejects(replayAssignments(p,path,altered,copies,sample.case),
    e=>e instanceof RequestMismatch && /Different assignment to saved.worst/.test(e.message));
});

async function finish(t,file,order) {
  const {bindings:{finishMachine:m,finishViews:views}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"race",nowMs:()=>0});
  t.after(()=>db.close());
  db.createInstance(m,"heat",{heat:"H8"});
  const commands=db.claimPendingOutbox("heat",0,m.protocol.command);
  assert.equal(commands.length,2);
  for (const lane of order) {
    const {attemptId,claimGen,kind}=commands.find(c=>c.kind.endsWith("."+lane));
    const payload=lane==="left"?410:540;
    assert.ok(db.dispatchEvent(m,"heat",{kind:kind+"::Clocked",attemptId,claimGen,payload}).accepted);
  }
  return views.v1(db.getState("heat").state);
}

test("two pending reads bind the previous payload and the new reply in opposite orders",async t=>{
  const {file,rows,lines}=await inspect(t,timing);
  assert.equal(rows.length,2);
  assert.match(lines.join("\n"),/left::Clocked → First · v1.margin = saved.time − input/);
  assert.match(lines.join("\n"),/right::Clocked → First · v1.margin = input − saved.time/);
  for (const row of rows) {
    const hold=row.claim.cells.find(c=>c.to==="Timing");
    assert.deepEqual(hold.values.find(v=>v.field==="saved.time").value,{key:"input"});
    const pair=row.examples.find(e=>e.change && e.state.tag==="Timing");
    assert.equal(pair.state.value.time,pair.change.after);
    assert.equal(pair.publicChange,false);
  }
  for (const order of [["left","right"],["right","left"]]) {
    assert.deepEqual(await finish(t,file,order),{result:"Lane 1",margin:130});
  }
  const earlier=await inspect(t,timing.replace("time: a }","time: 2 }"));
  const left=earlier.rows.find(r=>r.event.includes(".left::"));
  assert.deepEqual(left.claim.cells.find(c=>c.to==="Timing").values.find(v=>v.field==="saved.time").value,{literal:2});
  // The final arithmetic can remain exactly the same while the earlier
  // assignment changes. A single-handler equation means just that.
  const margins=xs=>xs.filter(x=>x.includes("v1.margin"));
  assert.deepEqual(margins(earlier.lines),margins(lines));
  assert.match(lines.join("\n"),/left::Clocked → Timing · next.time = input/);
  assert.match(earlier.lines.join("\n"),/left::Clocked → Timing · next.time = 2/);
  assert.deepEqual(await finish(t,earlier.file,["left","right"]),{result:"Lane 1",margin:538});
  assert.deepEqual(await finish(t,earlier.file,["right","left"]),{result:"Lane 1",margin:130});
});

test("a direct text assignment works without optional wrappers or a supplied table",async t=>{
  const {plan,lines,run}=await inspect(t,read("../grain/main.gamma"));
  assert.deepEqual(lines,["Reserving · Yard.reserve::Booked → Ready · v1.ticket = input."]);
  const result=await run(plan,null);
  const [row]=checkedAssignments(result,plan.digest);
  const [base,second]=row.examples;
  assert.deepEqual(second.change.path,[]);
  assert.equal(second.views.v1.ticket,second.inputs.at(-1).event.payload);
  assert.notEqual(base.views.v1.ticket,second.views.v1.ticket);
});

test("same destination with different assignments cannot be summarized by state alone",async t=>{
  const grain=read("../grain/main.gamma");
  const edited=grain.replace("enter Ready(code)","if code == bin { enter Ready(lot) } else { enter Ready(code) }");
  const {rows,lines}=await inspect(t,edited);
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.deepEqual(row.claim.cells.map(c=>c.to),["Ready","Ready"]);
  assert.deepEqual(row.copies.map(cs=>cs[0].value.key),["start.lot","input"]);
  assert.deepEqual(lines,[
    "Reserving · Yard.reserve::Booked → Ready · if input = start.bin · v1.ticket = start.lot.",
    "Reserving · Yard.reserve::Booked → Ready · if input ≠ start.bin · v1.ticket = input.",
  ]);
});

test("unsupported or impossible routes do not borrow a witness from another cell",async t=>{
  const unsupported=await inspect(t,tint.replace("ignore Release","defer Release"));
  assert.equal(unsupported.rows.length,0);
  assert.match(unsupported.report.rows[0].reason,/deferred replay/);
  const noVisits=await inspect(t,tint.replace("if sample.worst <= tolerance","if sample.worst < 0"));
  assert.doesNotMatch(noVisits.lines.join("\n"),/SignOff/);
  assert.match(noVisits.lines.join("\n"),/Retint · v1.worst/);
  const measured=r=>r.rows.find(x=>x.event.endsWith("::Measured"));
  const row=measured(noVisits.report);
  assert.deepEqual(row.proof.expected,["sat","sat","unsat","unsat"]);
  assert.deepEqual(row.claim.excluded.map(c=>c.index),[0]);
  assert.deepEqual(row.claim.cells.map(c=>[c.index,c.to]),[[1,"Retint"],[2,"Retry"]]);
  assert.deepEqual(await measure(t,noVisits.file,{daylight:0,shop:0}),["Retint","Retint","pine",0]);
  for (const edit of [
    x=>x.proof.expected.splice(1,1),
    x=>x.claim.excluded[0].index=1,
    x=>x.claim.excluded[0].line++,
  ]) {
    const bad=structuredClone(noVisits.report);
    edit(measured(bad));
    assert.deepEqual(assignmentSummary(bad,noVisits.digest),[]);
  }
  const missing=await inspect(t,timing.replace("time: a }","time: 1 }"));
  const right=missing.report.rows.find(r=>r.event.includes(".right::"));
  assert.equal(right.status,"open");
  assert.match(right.reason,/Missing a committed example/);
  assert.doesNotMatch(missing.lines.join("\n"),/right::/);
});

test("one return chooses both the status and the constructed description, including after recovery",async t=>{
  const rooms=read("../exp6-first-use/rooms/main.gamma");
  for (const changed of [false,true]) {
    const text=changed?rooms.replace(' + " for " + customer',' + " for " + slot'):rooms;
    const {file,rows,lines,digest}=await inspect(t,text);
    const holders=rows.filter(r=>r.event.endsWith("::Holder"));
    assert.deepEqual(holders.map(r=>r.state).sort(),["Recovering","Reserving"]);
    for (const row of holders) {
      assert.deepEqual(row.claim.cells.map(c=>c.index),[0,0]);
      assert.deepEqual(new Set(row.examples.map(e=>e.views.v1.status)),new Set(["Booked","Conflict"]));
    }
    const booked=lines.filter(l=>l.includes("for"));
    assert.equal(booked.length,2);
    for (const line of booked) {
      assert.ok(line.includes("if input = start.operation"));
      assert.ok(line.endsWith(changed ? '" for " + start.slot.' : '" for " + start.customer.'));
    }
    const plan=inductionPlan(gamma,file,digest,{events:true});
    const [row]=holders,h=plan.handlers.find(x=>x.event===row.event && x.from===row.state);
    const bad=structuredClone(row.claim.cells);
    bad[0].values.find(x=>x.field==="saved.detail").value=bad[1].values.find(x=>x.field==="saved.detail").value;
    assert.throws(()=>proveCases(plan,h,bad),/Incomplete or conflicting event rule/);
    const {bindings:{reserveMachine:m,reserveViews:views}}=await compile(gamma,file);
    const operation=JSON.stringify(["club","543"]),args={operation,room:"Alps",slot:"10am",customer:"Mika"};
    for (const match of [false,true]) {
      const db=new SqliteGammaStore({dbPath:":memory:",bootId:"room",nowMs:()=>11});
      t.after(()=>db.close());
      db.createInstance(m,"room",args);
      for (const [kind,payload] of [["Calendar.check::Known"],["Calendar.claim::Holder",match?operation:"another"]]) {
        const [{attemptId,claimGen}]=db.claimPendingOutbox("room",11,m.protocol.command);
        assert.ok(db.dispatchEvent(m,"room",{kind,payload,attemptId,claimGen}).accepted);
      }
      const view=views.v1(db.getState("room").state);
      assert.equal(view.status,match?"Booked":"Conflict");
      assert.equal(view.detail,match?"Alps 10am for "+(changed?"10am":"Mika"):"Alps 10am is already taken");
    }
  }
});

test("a timed write needs a handoff and a genuine restart, even with no table examples",async t=>{
  const radio=read("../auto-holdout/radio/app.gamma");
  const run=async text=>{
    const {file}=fixture(t,text),plan=inductionPlan(gamma,file);
    const report=await replyAssignments(gamma,file,plan.digest,plan);
    assert.equal(report.status,"analyzed",report.error);
    return checkedAssignments(report,plan.digest);
  };
  const rows=await run(radio);
  assert.equal(rows.length,4);
  const [crash]=rows.find(r=>r.event.endsWith("::UncertainCrash")).examples;
  assert.equal(crash.reboots.length,1);
  assert.equal(crash.reboots[0].attemptId,crash.inputs.at(-1).event.attemptId);
  assert.ok(crash.inputs.at(-2).atMs<crash.context.airTime);
  assert.equal(crash.prior.value.track,crash.views.v1.track);
  assert.deepEqual(await run(radio.replace("safe_until: air_time","safe_until: now")),[]);
});

test("the normal review reads the control table and refuses a missing optional tag",async t=>{
  const {file,dir}=fixture(t,tint);
  const out=join(dir,"inspection");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",maxBuffer:4<<20});
  assert.match(text,/v1\.worst = Some\(max\(input\.daylight, input\.shop\)\)/);
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const {digest}=e.currentInduction;
  assert.equal(checkedAssignments(e.replyAssignments,digest).length,3);
  const projected=e.current.projection;
  delete projected.views["v1.worst.tag"].SignOff;
  const bad=await replyAssignments(gamma,file,digest,projected,e.replyTables);
  assert.equal(bad.status,"unverified");
  assert.deepEqual(assignmentSummary(bad,digest),[]);
});

test("an answer that copies nothing still reads the same screen as a successful sibling",async t=>{
  const {rows}=await inspect(t,read("../sprint/packet/baseline.gamma"));
  assert.equal(rows.length,1);
  const samples=rows[0].examples;
  const posted=samples.find(e=>e.state.tag==="Posted"), other=samples.find(e=>e.state.tag==="CheckDesk");
  assert.deepEqual(other.views.v1,{status:"Check desk",attempt:0,millis:0});
  assert.deepEqual(posted.views.v1,{status:"Posted",attempt:posted.state.value.attempt,millis:posted.state.value.millis});
});

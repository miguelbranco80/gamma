// Independent SQLite inputs and terminal results. Include cases where
// every outcome uses the same state tag or the first model equates Strings.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkedTables,replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {tableLines} from "../../compiler/bin/model/reply-table-text.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=path=>readFileSync(join(import.meta.dirname,"..",path,"main.gamma"),"utf8");
const starter=read("../compiler/starter"), print=read("exp6-first-use/print"),
  rooms=read("exp6-first-use/rooms"), grain=read("grain");
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
const operation=JSON.stringify(["team-8","job-27"]);

async function inspect(t,text) {
  const {dir,file}=fixture(t,text);
  const plan=inductionPlan(gamma,file);
  const report=await replyTables(gamma,file,plan.digest,plan,dir);
  assert.equal(report.status,"analyzed",report.error);
  const {bindings,digest}=await compile(gamma,file);
  assert.equal(digest,plan.digest);
  const name=Object.keys(bindings).find(k=>k.endsWith("Machine"));
  const machine=bindings[name], view=bindings[name.slice(0,-7)+"Views"].v1;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>11});
  t.after(()=>store.close());
  let n=0;
  function run(args,written,...steps) {
    const id="instance-"+(++n);
    store.createInstance(machine,id,args);
    for (const [kind,payload] of steps) {
      const [cmd,extra]=store.claimPendingOutbox(id,11,machine.protocol.command);
      assert.equal(extra,undefined);
      assert.equal(cmd.kind,kind.split("::")[0]);
      const {attemptId,claimGen}=cmd;
      assert.ok(store.dispatchEvent(machine,id,{kind,attemptId,claimGen,payload}).accepted);
    }
    const {state}=store.getState(id);
    assert(machine.terminalTags.has(state.tag));
    assert.deepEqual(state.value,written);
    return view(state);
  }
  function proof(op,field="",state) {
    const row=report.rows.find(r=>r.operation===op && r.field.to.join(".")===field && (!state || r.state===state));
    assert.ok(row,op+"."+field);
    assert.equal(row.status,"proved",row.reason);
    const script=readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(script),row.proof.digest);
    assert.deepEqual(solve(script),row.proof.expected);
    const entry=tag=>row.claim.entries.find(e=>e.event===op+"::"+tag).cells;
    // Modify just the last universal question, retaining every earlier
    // example and both destinations. The bad assignment must be exposed.
    function refute(actual,wanted,other) {
      const at=script.indexOf("; Any uncovered");
      assert.ok(at>0);
      const changed=script.slice(0,at)+script.slice(at).replace("(= "+actual+" "+wanted+")","(= "+actual+" "+other+")");
      assert.notEqual(script,changed);
      assert.deepEqual(solve(changed),row.proof.expected.map(()=>"sat"));
    }
    return {row,entry,refute};
  }
  return {plan,report,proof,run,detail:tableLines(report,digest).join("\n")};
}

test("a returned literal differs from a launch copy even when the sampled parcel has the same text",async t=>{
  for (const literal of ["Unknown parcel","Depot closed",""]) {
    const {proof,run,plan}=await inspect(t,starter.replace('"Unknown parcel"',JSON.stringify(literal)));
    const {entry,refute}=proof("Desk.check");
    const [c]=entry("Missing");
    assert.equal(c.returned,"saved");
    assert.equal(c.value,literal);
    assert.equal(c.text,undefined);
    assert.equal(run({operation,parcel:"elsewhere"},literal,["Desk.check::Missing"]),literal);
    const ordinal=plan.strings.indexOf(literal);
    refute(ordinal,ordinal,plan.strings.indexOf("Cancelled"));
  }
});

test("two branches return different strings in the same state and both key and content matter",async t=>{
  // Removing the refinement lets the model assign the same String to
  // both launch arguments and both reply fields.
  for (const [text,weak] of [
    [print,false],
    [print.replace(" && job.content == body",""),true],
    [print.replace('type Document = String where self != ""','type Document = String'),false]
  ]) {
    const {proof,run,plan,detail}=await inspect(t,text);
    const {row,entry,refute}=proof("Spool.inspect");
    const [yes,no]=entry("Found");
    assert.deepEqual([yes.value,no.value],["Queued","Conflict"]);
    assert.ok([yes,no].every(c=>c.state==="Returned" && c.returned==="saved" && c.terminal));
    assert.match(detail,/input\.key = start\.operation/);
    assert.equal(detail.includes("input.content = start.content"),!weak);
    assert.equal(row.samples.filter(s=>s.trace.at(-1).event.kind==="Spool.inspect::Found").length,2);
    const h=plan.handlers.find(h=>h.from==="Checking" && h.event==="Spool.inspect::Found");
    refute(h.routes[0].updates.saved,plan.strings.indexOf("Queued"),plan.strings.indexOf("Conflict"));
    const args={operation,content:"independent job"};
    for (const key of [operation,"another key"]) for (const content of [args.content,"different"]) {
      const expected=key===operation && (weak || content===args.content) ? "Queued" : "Conflict";
      assert.equal(run(args,expected,["Spool.inspect::Found",{key,content}]),expected);
    }
    assert.equal(run(args,"Conflict",["Spool.inspect::Unreadable"]),"Conflict");
  }
});

test("a swapped room field changes the source, the proof and the SQLite result",async t=>{
  for (const field of ["room","slot"]) {
    const {plan,report,proof,run,detail}=await inspect(t,rooms.replace('detail: room }','detail: '+field+' }'));
    const {entry,row,refute}=proof("Calendar.check","detail");
    const [value]=entry("Unknown");
    assert.deepEqual(value.text,{source:"start."+field,stored:"saved.detail",prefix:"",suffix:""});
    assert.equal(proof("Calendar.check","status").entry("Unknown")[0].value,"Unknown room");
    assert.ok(detail.includes("Unknown start."+field+" (Returned, final)"));
    assert.doesNotMatch(detail,/Unknown reply/);
    const [a,b]=row.samples.filter(s=>s.trace.at(-1).event.kind==="Calendar.check::Unknown");
    assert.notEqual(a.shown,b.shown);
    const changed=structuredClone(a.trace);
    changed[0].init[field]=b.shown;
    assert.deepEqual(changed,b.trace);
    const h=plan.handlers.find(h=>h.event==="Calendar.check::Unknown");
    refute(h.routes[0].updates["saved.detail"],h.vars["start."+field],h.vars["start.customer"]);
    const args={operation,room:"Alps",slot:"10am",customer:"Mika"};
    const written={status:"Unknown room",detail:args[field]};
    assert.deepEqual(run(args,written,["Calendar.check::Unknown"]),{...written,done:true});
    b.shown="stale";
    assert.ok(!checkedTables(report,plan.digest).some(r=>r.operation==="Calendar.check"));
  }
});

test("an independent weight check leaves ticket copies intact and changing the source is visible",async t=>{
  for (const swapped of [false,true]) {
    const {proof,run,detail}=await inspect(t,swapped ? grain.replace("enter Ready(code)","enter Ready(bin)") : grain);
    const {entry,row}=proof("Yard.reserve","ticket");
    assert.equal(entry("Booked")[0].text.source,swapped ? "start.bin" : "input");
    assert.ok(detail.includes("Booked "+(swapped ? "start.bin" : "reply")+" (Ready, final)"));
    assert.equal(row.samples.find(s=>s.trace.at(-1).event.kind.endsWith("::UncertainCrash")).reboots.length,1);
    for (const kg of [1,44000]) for (const code of ["","Q-40","ticket № 8"]) {
      const args={lot:"A",bin:"Barn",kg,seed:true};
      const ticket=swapped ? "Barn" : code;
      assert.deepEqual(run(args,ticket,["Lab.test::Measured",{lot:"A",tenths:120}],["Yard.reserve::Booked",code]),
        {status:"Ready",ticket});
    }
  }
});

test("a missing literal alternative, failing helper or constrained source remains open",async t=>{
  for (const text of [
    print.replace('else { "Conflict" }','else { job.content }'),
    print.replace('if job.key','let discarded = 1 / 0 if job.key'),
    print.replace('if job.key','if request != request && job.key'),
    grain.replace("type Moisture",'type Code = String where self != ""\ntype Moisture')
      .replace("Booked(String)","Booked(Code)")
  ]) {
    const {report}=await inspect(t,text);
    const row=report.rows.find(r=>r.state==="Checking" || r.field.to[0]==="ticket");
    assert.equal(row.status,"open");
    assert.equal(row.proof,undefined);
  }
});

test("one waiting label and a returned string cover submission and the later inspection separately",async t=>{
  for (const saved of ["Queued","Recorded"]) {
    const text=print.replace('Saved => resume "Queued"','Saved => resume "'+saved+'"');
    const {report,proof,run}=await inspect(t,text);
    assert.deepEqual(report.rows.map(r=>r.state),["Checking","Reconciling","Submitting"]);
    const create=proof("Spool.create"), retry=proof("Spool.inspect","","Reconciling");
    assert.equal(create.entry("Saved")[0].value,saved);
    assert.deepEqual(create.row.samples.map(s=>s.reboots.length),[0,0,0,1]);
    assert.deepEqual(retry.entry("Found").map(c=>c.value),["Queued","Conflict"]);
    assert.ok(retry.row.samples.every(s=>s.trace.at(-1).from==="Reconciling"));
    const args={operation,content:"invoice"};
    const empty=["Spool.inspect::Empty"], occupied=["Spool.create::Occupied"];
    assert.equal(run(args,saved,empty,["Spool.create::Saved"]),saved);
    for (const content of ["invoice","receipt"]) {
      const expected=content===args.content ? "Queued" : "Conflict";
      assert.equal(run(args,expected,empty,occupied,["Spool.inspect::Found",{key:operation,content}]),expected);
    }
    assert.equal(run(args,"Conflict",empty,occupied,["Spool.inspect::Unreadable"]),"Conflict");
  }
});

test("a repeated waiting label or a computed return outside the literal fragment adds no table",async t=>{
  for (const result of ['"Checking receipt"','if content == "rare" { content } else { "Queued" }']) {
    const {report}=await inspect(t,print.replace('Saved => resume "Queued"','Saved => resume '+result));
    assert.deepEqual(report.rows.map(r=>r.state),["Checking","Reconciling"]);
    assert.ok(report.rows.every(r=>r.status==="proved"));
  }
});

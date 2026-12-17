// Compare each proof with separately chosen inputs and public outcomes.
// No benchmark source or expectation enters the compiler analysis.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { carryLines,displayCarry,replayCarry } from "../../compiler/bin/model/display-carry.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { adapters } from "../litter/adapters.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=name=>readFileSync(resolve(import.meta.dirname,"../litter",name),"utf8");
const source=read("cleanup.gamma"), {cases}=JSON.parse(read("manifest.json"));
function litter(id) {
  const {gamma:digest,edit}=cases[id];
  const text=edit ? source.replace(edit.from,edit.to) : source;
  assert.equal(hash(text),digest);
  return text;
}

async function example(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-display-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file);
  const result=await displayCarry(gamma,file,plan.digest,dir);
  return {dir,file,result,plan};
}

function audit(dir,row) {
  assert.equal(row.status,"proved",row.reason);
  const path=join(dir,row.proof.file);
  const script=readFileSync(path,"utf8");
  assert.equal(hash(script),row.proof.digest);
  assert.equal(execFileSync("z3",[path],{encoding:"utf8"}).trim(),"sat\nunsat");
  assert.equal(row.samples.length,2);
  assert.notEqual(row.samples[0].value,row.samples[1].value);
  return script;
}

// Exercise the real client with the organiser's phone adapter, including
// a lost answer after save, a stale answer and a second terminal read.
async function journey(dir,file,id,clear) {
  const {bindings:{createCleanup,cleanupViews}}=await compile(gamma,file);
  for (const [reply,message] of [["Accepted","Text sent"],["Refused","Call captain"],
    ["TimedOut","Check phone"],["Lost","Check phone"]]) {
    const calls=[],inbox=new DatabaseSync(":memory:");
    inbox.exec("CREATE TABLE messages (recipient TEXT, site TEXT, date TEXT, teams INTEGER)");
    const externals=adapters({count:9,reply},inbox,calls);
    const open=()=>createCleanup({db:join(dir,reply+".db"),externals});
    let client=open();
    const board=()=>cleanupViews.v1(client.get(id).state);
    try {
      client.create(id,{captain:"Rita",site:"Marsh",date:"Friday"});
      await client.runner.pump(id);
      client.choose(id,{narrow:true});
      for (let i=0;i<4;i++) {
        client.choose(id,{narrow:false});
        client.cancel(id);
        assert.deepEqual(board(),{message:"Texting",teams:5});
      }
      const sql="SELECT attempt_id,claim_gen,payload_json,status FROM outbox WHERE kind='Phone.text'";
      const [pending]=client.store.db.prepare(sql).all();
      assert.equal(pending.status,"Pending");
      const text={to:"Rita",site:"Marsh",date:"Friday",teams:5};
      assert.deepEqual(JSON.parse(pending.payload_json),text);
      if (reply==="Lost") {
        await assert.rejects(client.runner.pump(id),/reply lost/);
        await client.close();
        client=open();
        assert.deepEqual(board(),{message:"Texting",teams:5});
      }
      await client.runner.pump(id);
      const [done]=client.store.db.prepare(sql).all();
      assert.equal(done.status,"Settled");
      assert.equal(done.attempt_id,pending.attempt_id);
      assert.deepEqual(calls,[["count",{site:"Marsh",date:"Friday"}],["text",text]]);
      assert.deepEqual(inbox.prepare("SELECT teams FROM messages").all().map(r=>r.teams),
        ["Accepted","Lost"].includes(reply) ? [5] : []);
      const expected={message,teams:clear && message==="Check phone" ? 0 : 5};
      assert.deepEqual(board(),expected);
      assert.equal(client.runner.dispatch(id,{kind:"Phone.text::Accepted",
        attemptId:done.attempt_id,claimGen:done.claim_gen}).accepted,false);
      await client.close();
      client=open();
      assert.deepEqual(board(),expected);
    } finally { await client.close(); inbox.close(); }
  }
}

for (const id of ["baseline","h13","h17"]) test(id+" keeps or clears the issued number on the board",async t=>{
  const {dir,file,result,plan}=await example(t,litter(id));
  const [row]=result.rows;
  audit(dir,row);
  assert.equal(result.explored.stores,8);
  assert.deepEqual(row.claim.callers.map(c=>[c.event,c.ignored]),[["Choose",id!=="h17"],["Cancel",true]]);
  const [line]=carryLines(result,plan.digest,true);
  assert(line.length<=126);
  assert.match(line,/v1\.teams = Phone\.text\.teams while waiting and after replies/);
  assert.equal(line.includes("except TimedOut/UncertainCrash → 0."),id==="h13");
  for (const {value,runs} of row.samples) {
    assert(value>0 && value<=60);
    assert.deepEqual(runs.map(r=>r.reply.event.kind.split("::")[1]),["Accepted","Refused","TimedOut","UncertainCrash"]);
    for (const [i,r] of runs.entries()) {
      assert.equal(r.pending.payload.teams,value);
      assert.deepEqual(r.pending.payload,r.call.payload);
      assert.equal(r.call.attemptId,r.reply.event.attemptId);
      assert.equal(r.call.claimGen,r.reply.event.claimGen);
      assert.equal(r.reboots.length,Number(i===3));
      assert.deepEqual(r.reads.slice(0,-1).map(x=>x.phase),["Pending","Dispatched","Choose","Cancel"]);
      assert.deepEqual(r.reads.map(x=>x.shown),[value,value,value,value,id==="h13" && i>=2 ? 0 : value]);
    }
  }
  await journey(dir,file,id,id==="h13");
});

const station=`module Station
version 1
type Call { bay_name: String, express: Bool, cars: Int }
type Panel { stand: String, fast: Bool, car_count: Int }
event { Peek }
external Rail {
  send readonly list(route: Call, timeout: Duration) -> Measured(Int) | Closed | TimedOut
}
states v1 { Loading(Call) terminal Here(Call) terminal Later(Call) }
machine Station(name: String, rapid: Bool, count: Int) uses Rail {
  init() => {
    let train = Call { bay_name: name, express: rapid, cars: count }
    send Rail.list(train, timeout: 1s)
    enter Loading(train)
  }
  state Loading(x) {
    on Peek => { stay Loading(x) }
    on Rail.list::Measured(n) => {
      if n == 874123 { enter Later(x) }
      else { enter Here(x) }
    }
    on Rail.list::{Closed | TimedOut} => { enter Later(x) }
  }
}
view v1 -> Panel {
  Loading(x) => Panel { stand: x.bay_name, fast: x.express, car_count: x.cars }
  Here(y) => Panel { stand: y.bay_name, fast: y.express, car_count: y.cars }
  Later(z) => Panel { stand: z.bay_name, fast: z.express, car_count: z.cars }
}
`;

test("three unlike fields, a payload-bearing read and a renamed nested command",async t=>{
  const {dir,result}=await example(t,station);
  assert.equal(result.explored.stores,18);
  assert.deepEqual(result.rows.map(r=>[r.field,r.source]),[
    ["v1.stand","sent.route.bay_name"],["v1.fast","sent.route.express"],["v1.car_count","sent.route.cars"]]);
  for (const row of result.rows) {
    audit(dir,row);
    assert.equal(row.claim.replies[0].exits.length,2);
    for (const {value,runs} of row.samples) for (const run of runs) {
      assert.equal(run.call.kind,"Rail.list");
      assert.equal(run.call.readonly,true);
      assert.deepEqual(run.reads.map(r=>r.shown),[value,value,value,value]);
    }
  }
});

test("a changed assignment at launch, on a rare stay or after a rare reply with the same terminal",async t=>{
  const controls=[
    ["enter Loading(train)","enter Loading(train with { cars: count + 1 })"],
    ["stay Loading(x)","if x.cars == 874123 { stay Loading(x with { cars: 0 }) } else { stay Loading(x) }"],
    ["enter Later(x)","enter Later(x with { cars: n })"],
  ];
  for (const [from,to] of controls) {
    const {result}=await example(t,station.replace(from,to));
    assert.deepEqual(result.rows.map(r=>r.status),["proved","proved","open"]);
    assert.match(result.rows.at(-1).reason,/certify every/);
    assert(!carryLines(result,result.digest).join("\n").includes("car_count"));
  }
});

test("direct terminal literals include false and the empty string",async t=>{
  const text=station.replace("if n == 874123 { enter Later(x) }","if n == 874123 { enter Here(x) }")
    .replace("stand: z.bay_name, fast: z.express","stand: \"\", fast: false");
  const {dir,result}=await example(t,text);
  for (const [i,value] of ["",false].entries()) {
    const row=result.rows[i];
    audit(dir,row);
    assert.deepEqual(row.claim.replies.map(r=>r.value),[undefined,value,value]);
    for (const s of row.samples) assert.deepEqual(s.runs.map(r=>r.reads.at(-1).shown),[s.value,value,value]);
  }
});

test("replacement work, caller cancellation, deferred input, concurrent sends and partial views stay open",async t=>{
  for (const text of [litter("h01"),litter("h02"),litter("h05"),
    source.replace("enter Texting(teams)","send Phone.text(captain, site, date, teams, timeout: 5s) enter Texting(teams)"),
    source.replace('"Check phone", teams: n','"Check phone", teams: n + 0'),
    source.replace('"Text sent", teams: n','"Text sent", teams: n / (n - 15)')]) {
    const {result}=await example(t,text);
    assert.equal(result.rows[0].status,"open");
    assert.deepEqual(carryLines(result,result.digest),[]);
  }
});

test("wrong digest, missing SQLite result, altered proof, altered view and altered SQLite adapter",async t=>{
  const {dir,file,plan,result}=await example(t,source);
  const [row]=result.rows;
  const script=audit(dir,row);
  assert.deepEqual(carryLines(result,"stale"),[]);
  for (const edit of [
    x=>x.samples[0].runs.pop(),x=>x.claim.replies[0].value=0,x=>x.proof.expected[1]="sat",x=>x.proof.digest="changed"
  ]) {
    const altered=structuredClone(result);
    edit(altered.rows[0]);
    assert.deepEqual(carryLines(altered,result.digest),[]);
  }
  const v=plan.handlers.find(h=>h.event==="Phone.text::Refused").vars.saved;
  const changed=script.replace("(distinct "+v+" "+v+")","(distinct "+v+" 0)");
  assert.equal(execFileSync("z3",["-in","-smt2"],{input:changed,encoding:"utf8"}).trim(),"sat\nsat");
  const p=await enforcedProgram(gamma,file),fresh=await program(gamma,file,p);
  const [sample]=row.samples;
  const faulty={...fresh,views:{v1:s=>({...fresh.views.v1(s),teams:0})}};
  await assert.rejects(replayCarry(p,faulty,row.claim,sample,sample.runs[0].reply),/Public read/);
  const proto=SqliteGammaStore.prototype, claim=proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const rows=claim.apply(this,args);
    for (const row of rows) if (row.kind==="Phone.text") row.payload.teams++;
    return rows;
  });
  const broken=await displayCarry(gamma,file,plan.digest);
  assert.equal(broken.status,"disagreement");
  assert.match(broken.error,/Claim differs/);
  assert(!carryLines(broken,plan.digest,true).join("").includes("Proved"));
  writeFileSync(file,litter("h13"));
  const stale=await displayCarry(gamma,file,plan.digest);
  assert.equal(stale.status,"unverified");
  assert.deepEqual(carryLines(stale,plan.digest),[]);
});

test("all launch routes must agree, and a constant issue cannot supply two examples",async t=>{
  const original="enter Texting(teams)";
  const another=body=>source.replace(original,"if people == 119 { enter Texting("+body+") } else { "+original+" }");
  const good=await example(t,another("teams + 0"));
  const [row]=good.result.rows;
  audit(good.dir,row);
  assert.equal(row.claim.issues.length,2);
  const bad=await example(t,another("teams + 1"));
  assert.match(bad.result.rows[0].reason,/certify every/);
  const fixed=await example(t,source.replace("let teams = teamCount(people, route.narrow)","let teams = 9"));
  assert.match(fixed.result.rows[0].reason,/two different requests/);
  for (const {result} of [bad,fixed]) assert.deepEqual(carryLines(result,result.digest),[]);
});

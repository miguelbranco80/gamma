import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {standaloneExamples,standaloneReply} from "../../compiler/bin/model/remote-admission.mjs";
import {checkedRemoteCoverage,checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {remoteBranches,remoteLines} from "../../compiler/bin/model/remote-rule-text.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=path=>readFileSync(join(import.meta.dirname,"..",path+".gamma"),"utf8");
const copy=x=>JSON.parse(JSON.stringify(x));
const ticket=`module Ticket
version 1
external Desk {
  send readonly inspect(serial: String, timeout: Duration) -> Seen(String) | TimedOut
}
states v1 { Checking terminal Valid terminal Disputed terminal Later }
machine Ticket(serial: String) uses Desk {
  init() => {
    send Desk.inspect(serial, timeout: 5s)
    enter Checking
  }
  state Checking {
    on Desk.inspect::Seen(tag) =>
      if tag == serial { enter Valid } else { enter Disputed }
    on Desk.inspect::TimedOut => enter Later
  }
}
contract {
  enforce own on Desk.inspect::Seen(sent, tag) => tag == sent
}`;
const reversed=ticket.replace("tag == serial","tag != serial");
const measured="Lab.test::Measured";
const grain=read("grain/main")+
  "\ncontract { enforce lot_echo on Lab.test::Measured(sent, m) => m.lot == sent }\n";
const mismatch=grain.replace("sample.lot != lot","sample.lot == lot");

async function inspect(t,source) {
  const {dir,file}=fixture(t,source), report=copy(await remoteRules(gamma,file,undefined,dir));
  const digest=report.digest;
  assert.equal(report.status,"analyzed",report.error);
  assert.ok(checkedRemoteCoverage(report,digest));
  const rows=checkedRemoteRules(report,digest);
  for (const row of rows) {
    const file=join(dir,row.proof.file);
    assert.equal(hash(readFileSync(file)),row.proof.digest);
    const actual=execFileSync("z3",[file],{encoding:"utf8"}).trim().split("\n");
    assert.deepEqual(actual,row.proof.expected);
    if (row.claim.fresh?.admission) assert.match(readFileSync(file,"utf8"),/Fresh matching requests/);
  }
  return {file,dir,report,digest,rows,find:event=>rows.find(r=>r.event===event),
    text:remoteLines(report,digest).join("\n")};
}

// Drive a real read twice using a fixed serial independent of the
// solver. The first answer is well typed and refused before the handler.
// An actual reboot reclaims this attempt and supplies a valid answer.
async function reopen(file,dir,expected) {
  const {bindings:{ticketMachine:machine}}=await compile(gamma,file);
  const dbPath=join(dir,"ticket.db");
  let steps=0;
  const watched={...machine,step(...args) { steps++; return machine.step(...args); }};
  const open=bootId=>new SqliteGammaStore({dbPath,bootId,nowMs:()=>0});
  const worker=(store,generation,value)=>createRunner(watched,store,{
    execEmit:assert.fail,execSend(c) {
      assert.equal(c.attemptId,1);
      assert.equal(c.claimGen,generation);
      assert.deepEqual(c.payload,{serial:"A"});
      return {tag:"Seen",value};
    }
  });
  const first=open("first");
  try {
    const runner=worker(first,1,"B");
    runner.create("case",{serial:"A"});
    await assert.rejects(runner.pump("case"),ContractError);
    assert.equal(steps,0);
    assert.equal(first.getState("case").state.tag,"Checking");
    assert.equal(first.db.prepare("SELECT status FROM outbox").get().status,"Dispatched");
  } finally { first.close(); }
  const second=open("second");
  try {
    const pump=await worker(second,2,"A").pump("case");
    assert.equal(pump.abandonedRecovered,1);
    assert.equal(steps,1);
    assert.equal(JSON.parse(second.db.prepare("SELECT state_json FROM envelopes").get().state_json).tag,expected);
    const q=second.db.prepare("SELECT status,claim_gen FROM outbox").get();
    assert.deepEqual([q.status,q.claim_gen],["Settled",2]);
  } finally { second.close(); }
}

for (const [source,live,blocked] of [[ticket,"Valid","Disputed"],[reversed,"Disputed","Valid"]])
  test("a matching reply can only reach "+live+" here, even after reclaim",async t=>{
    const {file,dir,rows:[r,timeout],text}=await inspect(t,source);
    const a=r.claim.fresh.admission;
    assert.deepEqual(a.site.requests.map(x=>x.linked),[["request.serial"]]);
    assert.deepEqual(a.blocked.map(b=>b.to),[blocked]);
    assert.deepEqual(r.claim.cells.map(c=>c.to),[live]);
    assert.deepEqual(r.examples.map(e=>e.state.tag),[live]);
    assert.equal(r.examples[0].source.payload.serial,r.examples[0].inputs.at(-1).event.payload);
    assert.deepEqual(r.proof.expected,["sat","sat","unsat","unsat"]);
    assert.deepEqual(timeout.examples.map(e=>e.state.tag),["Later"]);
    assert.equal(timeout.claim.fresh,undefined);
    for (const s of [text,remoteBranches("Seen",r).join("\n")]) {
      assert.match(s,/Fresh runs check own \(L\d+\).*\n\s+This reply cannot take exit/);
      assert.ok(s.includes("to "+blocked));
      assert.doesNotMatch(s,/bug|wrong|never reaches|must change/i);
    }
    await reopen(file,dir,live);
  });

test("a reversed serial test explains why a matching ticket cannot enter Valid",t=>{
  const {dir,file}=fixture(t,reversed);
  const text=execFileSync(gamma,["review",file,"--decisions","--out","audit"],
    {cwd:dir,encoding:"utf8",timeout:180000});
  assert.match(text,/Desk\.inspect::Seen.*finish in Disputed/);
  assert.match(text,/Fresh runs check own/);
  assert.match(text,/This reply cannot take exit 1 .* to Valid\./);
  assert.doesNotMatch(text,/finish in Valid/);
  const evidence=JSON.parse(readFileSync(join(dir,"audit","report.json"))).evidence;
  const rows=checkedRemoteRules(evidence.remoteRules,evidence.currentInduction.digest);
  assert.equal(rows[0].claim.fresh.admission.blocked[0].to,"Valid");
});

test("a changed check or sent value changes the feasible set independently",async t=>{
  const denied=ticket.replace("tag == sent","tag != sent");
  const {rows:[different]}=await inspect(t,denied);
  assert.deepEqual(different.claim.fresh.admission.blocked.map(b=>b.to),["Valid"]);
  assert.notEqual(different.examples[0].source.payload.serial,different.examples[0].inputs.at(-1).event.payload);
  for (const source of [ticket.replace("tag == sent",'tag == sent || tag == "other"'),
    ticket.replace("Desk.inspect(serial,",'Desk.inspect("counter",'),ticket.split("contract {")[0]]) {
    const {rows:[r]}=await inspect(t,source);
    assert.equal(r.claim.fresh?.admission,undefined);
    assert.deepEqual(r.proof.expected,["sat","sat","unsat"]);
    assert.deepEqual(r.examples.map(e=>e.state.tag).sort(),["Disputed","Valid"]);
  }
});

test("the matching command can come from a conditional caller decision",async t=>{
  const queued=ticket.replace("states v1 { Checking","event { Queue { code: String } }\nstates v1 { Idle Checking")
    .replace(/init\(\) => [\s\S]*?state Checking \{/,`init() => enter Idle
  state Idle {
    on Queue(item) =>
      if item.code == serial {
        send Desk.inspect(item.code, timeout: 5s)
        enter Checking
      } else { stay Idle }
  }
  state Checking {
    ignore Queue`);
  const {rows:[r]}=await inspect(t,queued);
  assert.deepEqual(r.claim.fresh.admission.site.requests.map(x=>x.event),["Queue"]);
  assert.deepEqual(r.claim.fresh.admission.blocked.map(x=>x.to),["Disputed"]);
  const [e]=r.examples;
  assert.equal(e.inputs[1].event.kind,"Queue");
  assert.equal(e.inputs[1].event.payload.code,e.source.payload.serial);
  assert.equal(e.context.serial,e.inputs.at(-1).event.payload);
});

test("both the initial measurement and the retry bind the lot",async t=>{
  const {find,text,report}=await inspect(t,mismatch);
  const r=find(measured), a=r.claim.fresh.admission;
  assert.deepEqual(a.site.requests.map(s=>s.event),[null,"Lab.test::TimedOut"]);
  assert.deepEqual(a.blocked.map(x=>[x.to,x.sends]),[["Reserving",["Yard.reserve"]],["Dry",[]]]);
  assert.deepEqual(r.examples.map(x=>x.state.tag),["Hold"]);
  assert.match(text,/to Reserving with Yard\.reserve/);
  assert.ok(report.rows.some(r=>r.event==="Yard.reserve::Booked" && r.status==="open"));
  const high=await inspect(t,grain.replace("m.lot == sent","m.lot == sent && m.tenths > 140"));
  const only=high.find(measured);
  assert.deepEqual(only.claim.fresh.admission.blocked.map(x=>x.to),["Hold","Reserving"]);
  assert.equal(only.examples[0].state.tag,"Dry");
  assert.ok(only.examples[0].inputs.at(-1).event.payload.tenths>140);
});

test("a different retry body keeps all three exits possible",async t=>{
  const other=mismatch.replace("          send Lab.test(lot,",'          send Lab.test("another",');
  const {find}=await inspect(t,other), r=find(measured);
  assert.equal(r.claim.fresh?.admission,undefined);
  assert.equal(r.claim.excluded,undefined);
  assert.deepEqual(r.examples.map(x=>x.state.tag).sort(),["Dry","Hold","Reserving"]);
  const x=r.examples.find(x=>x.state.tag==="Reserving");
  assert.equal(x.source.attemptId,2);
  assert.equal(x.inputs[1].event.kind,"Lab.test::TimedOut");
  assert.equal(x.source.payload.lot,"another");
  assert.equal(x.inputs.at(-1).event.payload.lot,"another");
  assert.notEqual(x.context.lot,"another");
});

test("a blocked exit on one reply leaves the same destination reachable via lookup",async t=>{
  const source=read("exp6-first-use/files/main").replace("{ enter Archived(sha256) }",
    "{ if result != sha256 { enter Archived(sha256) } else { enter Conflict(sha256) } }");
  const {find}=await inspect(t,source);
  const stored=find("Vault.publish::Stored"), found=find("Vault.lookup::Found");
  assert.deepEqual(stored.claim.fresh.admission.blocked.map(b=>b.to),["Archived"]);
  assert.equal(stored.examples[0].state.tag,"Conflict");
  assert.equal(found.examples[0].state.tag,"Archived");
  assert.equal(found.claim.fresh?.admission,undefined);
});

test("two exits on the same line can both name the same destination",async t=>{
  const {rows:[r]}=await inspect(t,ticket.replace("enter Disputed","enter Valid"));
  const [live]=r.claim.cells,[blocked]=r.claim.fresh.admission.blocked;
  assert.equal(live.line,blocked.line);
  assert.equal(live.to,blocked.to);
  assert.equal(r.examples[0].state.tag,blocked.to);
  assert.notEqual(live.index,blocked.index);
});

test("no admission or an unproved link to saved data does not erase an unseen exit",async t=>{
  const blocked=ticket.replace("tag == sent","tag != tag");
  const pickup=read("auto-holdout/field/pickup/app")+
    '\ncontract { enforce proof on Locker.release::Released(sent, answer) => answer.slot == sent && answer.slip != "" }\n';
  for (const [source,event] of [[blocked,"Desk.inspect::Seen"],[pickup,"Locker.release::Released"]]) {
    const {report,text}=await inspect(t,source);
    const row=report.rows.find(x=>x.event===event);
    assert.equal(row.status,"open");
    assert.match(row.reason,/of 2 reply cases/);
    assert.equal(row.proof,undefined);
    assert.doesNotMatch(text,/cannot take/);
  }
});

test("changed admission rules, sources, exits or solver results withdraw the finding",async t=>{
  const {report,digest}=await inspect(t,reversed);
  for (const edit of [r=>r.claim.fresh.admission.rules.pop(),r=>r.claim.fresh.admission.site.requests.pop(),
    r=>r.claim.fresh.admission.blocked[0].to="Elsewhere",r=>r.claim.excluded.pop(),
    r=>r.proof.expected.shift(),r=>delete r.proof,r=>r.examples[0].source.payload.serial="stale"]) {
    const broken=copy(report);
    edit(broken.rows[0]);
    assert.equal(checkedRemoteCoverage(broken,digest),undefined);
    assert.deepEqual(remoteLines(broken,digest),[]);
  }
});

test("admission cannot erase a contradictory SQLite commit from the first search",async t=>{
  const {file}=fixture(t,ticket), p=await enforcedProgram(gamma,file), fresh=await enforcedProgram(gamma,file,p);
  const plan=inductionPlan(gamma,file,p.info.digest),h=plan.handlers.find(x=>x.event==="Desk.inspect::Seen");
  // Make both running validators invert the rule. They agree with
  // each other and lack one branch, but contradict the source proof.
  for (const m of [p.machine,fresh.machine]) {
    const real=m.protocol;
    m.protocol={...real,exchange(op,request,context,reply) {
      if (op!=="Desk.inspect" || reply.tag!=="Seen") return real.exchange(op,request,context,reply);
      if (reply.value===request.serial) throw new ContractError(p.layout.rules[0]);
    }};
  }
  const search={explored:{decisions:0,stores:0},cache:[],traces:[]};
  const direct=standaloneExamples(gamma,file,plan,p,search);
  await assert.rejects(direct(fresh,h,standaloneReply(plan,p,h),new Set()),
    e=>e instanceof RequestMismatch && /committed reply contradicts/.test(e.message));
  assert.equal(search.cache[0].at(-1).frame.state.tag,"Disputed");
});

for (const kind of ["adapter","store"]) test("a changed "+kind+" on replay remains a disagreement",async t=>{
  const {file}=fixture(t,reversed), proto=SqliteGammaStore.prototype;
  const claim=proto.claimPendingOutbox, persist=proto.persistTransitionInTx;
  let changed=0;
  if (kind==="adapter") t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const batch=claim.apply(this,args);
    for (const c of batch) { c.payload.serial+="edited"; changed++; }
    return batch;
  });
  else t.mock.method(proto,"persistTransitionInTx",function(...args) {
    const result=persist.apply(this,args);
    changed+=this.db.prepare("UPDATE envelopes SET state_json=json_set(state_json,'$.tag','Valid') "+
      "WHERE json_extract(state_json,'$.tag')='Disputed'").run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
});

test("a failed search cannot silently restart under different assumptions",async t=>{
  const {file}=fixture(t,ticket),p=await enforcedProgram(gamma,file),fresh=await enforcedProgram(gamma,file,p);
  const plan=inductionPlan(gamma,file,p.info.digest),h=plan.handlers.find(x=>x.event==="Desk.inspect::Seen");
  const fault=new Error("interrupted search");
  let reads=0;
  const search={explored:{decisions:0,stores:0},cache:[],
    get traces(){if (++reads===1) throw fault; return [];}};
  const run=standaloneExamples(gamma,file,plan,p,search);
  await assert.rejects(run(fresh,h,standaloneReply(plan,p,h),new Set()),e=>e===fault);
  assert.equal(reads,1);
  assert.equal(search.explored.stores,0);
});

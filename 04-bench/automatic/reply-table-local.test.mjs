// Independent tickets and recipient data. A remote commit can make
// progress visible before a separate Writer transaction ends the task.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import {Recipients} from "../exp4-payments/providers.ts";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {certifyTable,tableJobs} from "../../compiler/bin/model/reply-table.mjs";
import {checkedTables,replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {tableLines} from "../../compiler/bin/model/reply-table-text.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=name=>readFileSync(join(import.meta.dirname,"../exp4-payments",name+".gamma"),"utf8");
const original=source("payout-v2");

function fixture(t,text=original,peer=true) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-reply-caller-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"task.gamma"),writer=join(dir,"writer.gamma");
  writeFileSync(file,text);
  writeFileSync(join(dir,"protocol.gamma"),source("protocol"));
  if (peer) writeFileSync(writer,source("writer"));
  const plan=inductionPlan(gamma,file);
  return {file,writer,dir,plan,run:(out,projection=plan)=>replyTables(gamma,file,plan.digest,projection,out)};
}

const none={tag:"None"}, some=value=>({tag:"Some",value});
const order={payee:"Linn",gross:30303,currency:"CHF"}, operation='["shop","A"]';
const payment={...order,operation,fee:303,net:30000};
const posting="bank/"+operation, entry="entry/"+operation;
const expected=new Map([
  ["Bank.post::Posted",["Recording","Posted"]],["Bank.post::TimedOut",["Looking","Pending"]],
  ["Bank.post::UncertainCrash",["Looking","Pending"]],["Bank.lookup::Found",["Recording","Posted"]],
  ["Bank.lookup::NotFound",["Looking","Pending"]],["Bank.lookup::TimedOut",["Looking","Pending"]],
]);

// A crash recovery can start lookup in the very same pump. The trace
// callback runs after the remote commit and before the next decision.
async function journey({openPayout,writerProgram},dir,route) {
  const bank=new Recipients(":memory:"), db=join(dir,route+".db");
  bank.expect(operation,order.payee,order.gross);
  let allow=false, probes=0;
  const reads=[],errors=[];
  const externals={...bank.externals,Bank:{
    async post(...args) {
      const answer=await bank.externals.Bank.post(...args);
      if (route==="lost") throw new Error("Lost bank acknowledgment");
      return route==="timeout" ? {tag:"TimedOut"} : answer;
    },
    async lookup(...args) {
      probes++;
      if (probes===1) return {tag:"NotFound"};
      if (probes===2) return {tag:"TimedOut"};
      return bank.externals.Bank.lookup(...args);
    },
  }};
  const ticket=()=>service.for("shop").resume("A");
  const open=()=>openPayout({db,writer:writerProgram,externals,verify:(...args)=>allow && bank.verify(...args),
    onError:e=>errors.push(e),
    onTrace({eventKind,instanceId,stateTag}) {
      if (instanceId===operation && eventKind.startsWith("Bank."))
        reads.push([eventKind,stateTag,ticket().status("v2").status]);
    }});
  let service=open();
  const inspect=new DatabaseSync(db,{readOnly:true});
  const reopen=async()=>{await service.close();service=open();};
  function posted() {
    assert.deepEqual(ticket().status("v1"),{status:"Pending",receipt:none});
    assert.deepEqual(ticket().status("v2"),{status:"Posted",receipt:some(posting),entry:none});
    const row=inspect.prepare("SELECT * FROM local_calls WHERE caller=?").get(operation);
    assert.equal(row.wait_tag,"Recording");
    assert.equal(row.answer_json,null);
    assert.deepEqual(JSON.parse(row.subject_json),{payment,posting});
    return row.batch;
  }
  try {
    service.for("shop").submit("A",order);
    await service.step();
    if (route==="lost") {
      await assert.rejects(service.step(),/Lost bank acknowledgment/);
      await reopen();
    } else await service.step();
    if (route!=="direct") for (let n=0;n<3;n++) await service.step();
    const events=route==="direct" ? ["Bank.post::Posted"] : [
      route==="lost" ? "Bank.post::UncertainCrash" : "Bank.post::TimedOut",
      "Bank.lookup::NotFound","Bank.lookup::TimedOut","Bank.lookup::Found"];
    assert.deepEqual(reads,events.map(k=>[k,...expected.get(k)]));
    assert.equal(posted(),null);
    await reopen();
    assert.equal(await service.step(),0);
    assert.equal(posted(),null);
    assert.equal(service.flush(),true);
    await service.step();
    await assert.rejects(service.step(),/Unconfirmed local evidence/);
    assert.ok(posted());
    await reopen();
    assert.ok(posted());
    allow=true;
    await service.step();
    assert.deepEqual(ticket().status("v2"),{status:"Paid",receipt:some(posting),entry:some(entry)});
    assert.equal(bank.calls("write").length,1);
    assert.equal(bank.calls("post").length,1);
    assert.deepEqual(errors,[]);
  } finally {inspect.close();await service.close();bank.close();}
}

for (const name of ["payout","payout-v2"]) test(name+" · remote caller status precedes local delivery",async t=>{
  const {dir,file,writer,run,plan}=fixture(t,source(name));
  const {projection}=JSON.parse(execFileSync(gamma,["verify",file,"--automatic","--json"],
    {encoding:"utf8",timeout:60000,maxBuffer:16<<20}));
  const report=await run(dir,projection);
  assert.equal(report.status,"analyzed",report.error);
  const {bindings:{openPayout}}=await compile(gamma,file);
  const {bindings:{writerProgram},digest}=await compile(gamma,writer);
  const covered=new Set();
  for (const r of report.rows) {
    assert.equal(r.status,"proved",r.reason);
    assert.deepEqual(r.field,{view:"v2",to:["status"]});
    const script=readFileSync(join(dir,r.proof.file),"utf8");
    assert.equal(hash(script),r.proof.digest);
    const answers=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,["sat","sat","sat","unsat"]);
    for (const {trace,caller,state,shown,reboots} of r.samples) {
      const {event}=trace.at(-1);
      covered.add(event.kind);
      assert.deepEqual([state,shown],expected.get(event.kind));
      assert.equal(caller.id,trace[0].init.operation);
      assert.equal(caller.writer,digest);
      assert.equal(caller.state.tag,state);
      assert.equal(caller.version,trace.length);
      assert.equal(reboots.length,Number(event.kind.endsWith("::UncertainCrash")));
      if (state==="Recording") {
        assert.equal(caller.state.value.posting,event.payload);
        assert.equal(caller.waiting.subject.posting,event.payload);
        assert.equal(caller.waiting.subject.payment.operation,caller.id);
        assert.equal(caller.waiting.attemptId,event.attemptId+1);
      } else assert.equal(caller.waiting,null);
    }
  }
  assert.deepEqual(covered,new Set(expected.keys()));
  assert.match(tableLines(report,plan.digest).join("\n"),/caller snapshots.*local reply/);
  for (const line of tableLines(report,plan.digest,true)) assert.match(line,/^At caller commit/);
  const saved=JSON.parse(JSON.stringify(report));
  assert.equal(checkedTables(saved,plan.digest).length,2);
  for (const r of saved.rows) r.samples[0].caller.writer="other";
  assert.deepEqual(checkedTables(saved,plan.digest),[]);
  for (const route of ["direct","timeout","lost"]) await journey({openPayout,writerProgram},dir,route);
});

test("the caller key is distinct from a keyed reply, a local reply or a Writer",async t=>{
  const {file,plan}=fixture(t);
  const p=await enforcedProgram(gamma,file);
  const job=[...tableJobs(plan,p)].find(j=>j.operation==="Bank.post");
  const {machine:m}=p;
  assert.equal(p.key,"operation");
  assert(!m.keyedReplies?.size);
  for (const change of [
    {keyedReplies:new Set(["Bank.post::Posted"])},{local:{...m.local,role:"writer"}},
    {local:{...m.local,reply:"Bank.post::Posted"}},{local:{...m.local,operation:"Bank.post"}},
  ]) assert.throws(()=>certifyTable(plan,{...p,machine:{...m,...change}},job));
  for (const alter of [r=>r.localReplies.push("true"),r=>r.sends[0].operation="Other.port",r=>r.entered=false]) {
    const bad=structuredClone(job);
    alter(bad.hs.find(h=>h.event==="Bank.post::Posted").routes[0]);
    assert.throws(()=>certifyTable(plan,p,bad));
  }
});

test("missing or ambiguous Writer and a refused call cannot earn coverage",async t=>{
  const {file,plan,run,writer,dir}=fixture(t,original,false);
  const missing=await run();
  assert(missing.rows.every(r=>r.status==="open" && /No matching local peer/.test(r.reason)));
  for (const destination of [writer,join(dir,"second.gamma")]) writeFileSync(destination,source("writer"));
  const ambiguous=await run();
  assert(ambiguous.rows.every(r=>r.status==="open" && /Multiple matching peers/.test(r.reason)));
  const selected=await replyTables(gamma,file,plan.digest,plan,undefined,writer);
  assert.equal(checkedTables(selected,plan.digest).length,2);
  assert(selected.rows.every(r=>r.claim.callerCommit));
  const invalid=await replyTables(gamma,file,plan.digest,plan,undefined,file);
  assert(invalid.rows.every(r=>r.status==="open" && /opposite role/.test(r.reason)));
  const refusal=fixture(t,original.replace("payment: payment(operation, payee",'payment: payment("other", payee'));
  const denied=await refusal.run();
  assert(denied.rows.every(r=>r.status==="open" && /Missing guarded replay/.test(r.reason)));
  assert.deepEqual(checkedTables(denied,refusal.plan.digest),[]);
});

test("changing only the public label does not finish the caller",async t=>{
  const {plan,run}=fixture(t,original.replace('status: "Posted"','status: "Paid"'));
  const report=await run();
  assert.equal(checkedTables(report,plan.digest).length,2);
  for (const row of report.rows) {
    const [example]=row.samples;
    assert.equal(example.state,"Recording");
    assert.equal(example.shown,"Paid");
    assert.ok(example.caller.waiting);
    assert.equal(row.claim.entries[0].cells[0].terminal,false);
  }
});

test("a lost or altered local queue row invalidates the example despite an unchanged view",async t=>{
  const {run,plan}=fixture(t);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let mutation;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    if (result.state.tag==="Recording") this.db.exec(mutation);
    return result;
  });
  for (mutation of ["DELETE FROM local_calls",
    "UPDATE local_calls SET subject_json=json_set(subject_json,'$.posting','other')",
    "UPDATE local_calls SET wait_tag='wrong'"]) {
    const result=await run();
    assert.equal(result.status,"disagreement",result.error);
    assert.match(result.error,/waiting local call/);
    assert.deepEqual(tableLines(result,plan.digest),[]);
  }
});

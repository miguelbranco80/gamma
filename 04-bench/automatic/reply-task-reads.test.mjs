// Generated client tickets and independent SQLite reads. Stop before
// the Writer can answer. A correct label can hide either a wrong receipt
// or a different posting sitting in the local queue.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {directReplyStep} from "../../compiler/bin/model/reply-prefixes.mjs";
import {replayTaskReads} from "../../compiler/bin/model/reply-task-run.mjs";
import {beforeHandoff} from "../../compiler/bin/model/scripted-peer.mjs";
import {countReplies,coverageLines} from "../../compiler/bin/model/reply-coverage.mjs";
import {taskReadRule} from "../../compiler/bin/model/reply-task-proof.mjs";
import {checkedTaskReads,replyTaskReads,taskReadLines} from "../../compiler/bin/model/reply-task-reads.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read=(folder,name)=>readFileSync(join(import.meta.dirname,"..",folder,name+".gamma"),"utf8");
const payFolder="exp4-payments", pubFolder="exp5-publish";
const payout=read(payFolder,"payout"), payout2=read(payFolder,"payout-v2"), publish=read(pubFolder,"publish");
const none={tag:"None"}, some=value=>({tag:"Some",value});
const operation='["sales","154"]', args={payee:"Lise",currency:"CHF",gross:30303};
const bankPost="committed / 72", token="permit / 381";

function fixture(t,text,peer=true) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-task-read-")), pub=text.startsWith("module Publish");
  const folder=pub?pubFolder:payFolder, writer=join(dir,"peer.gamma"),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  writeFileSync(join(dir,"protocol.gamma"),read(folder,"protocol"));
  if (peer) writeFileSync(writer,read(folder,pub?"indexer":"writer"));
  const plan=inductionPlan(gamma,file,undefined,{views:true}), {digest}=plan;
  const {projection}=JSON.parse(execFileSync(gamma,["verify",file,"--automatic","--json"],{maxBuffer:16<<20}));
  const run=(out,link,control=projection)=>replyTaskReads(gamma,file,digest,control,out,link);
  return {file,writer,dir,plan,digest,projection,run,pub};
}

async function inspect(t,text) {
  const f=fixture(t,text), report=await f.run(f.dir);
  assert.equal(report.status,"analyzed",report.error);
  const {bindings,digest}=await compile(gamma,f.file), peer=await compile(gamma,f.writer);
  assert.equal(digest,f.digest);
  assert.equal(peer.digest,report.writer);
  const rows=checkedTaskReads(JSON.parse(JSON.stringify(report)),digest,peer.digest);
  assert.equal(rows.length,report.rows.length,report.rows.find(r=>r.status==="open")?.reason);
  for (const r of rows) {
    const script=readFileSync(join(f.dir,r.proof.file),"utf8");
    assert.equal(hash(script),r.proof.digest);
    assert.deepEqual(execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/),["sat","unsat"]);
    assert.ok(r.examples.every(e=>e.caller.id===e.inputs[0].init.operation && e.caller.writer===peer.digest &&
      e.caller.version===e.inputs.length && e.inputs.every(i=>!i.event?.kind.startsWith(f.pub?"Catalog.":"Ledger."))));
  }
  return {...f,bindings,writerProgram:f.pub?peer.bindings.indexerProgram:peer.bindings.writerProgram,
    rows,report,lines:taskReadLines(report,digest)};
}

async function ticket(f,route) {
  const db=join(f.dir,route+".db"), errors=[], seen=[];
  const externals=f.pub ? {
    Objects:{async inspect({blob}) {seen.push(blob);return {tag:"Absent"};}},
    Repository:{current:assert.fail,apply:assert.fail,find:assert.fail},
  }:{
    Approvals:{async check({order}) {
      seen.push(order.operation);
      return route==="denied"?{tag:"Denied"}:{tag:"Granted",value:token};
    }},
    Bank:{
      async post({permit}) {
        seen.push(permit);
        return route==="post"?{tag:"Posted",value:bankPost}:{tag:"TimedOut"};
      },
      async lookup({order}) {seen.push(order.payee); return {tag:"Found",value:bankPost};},
    },
    Storage:{write:assert.fail,watch:assert.fail},
  };
  const open=f.pub?f.bindings.openPublish:f.bindings.openPayout;
  const service=open({db,writer:f.writerProgram,externals,verify:assert.fail,onError:e=>errors.push(e)});
  const inspect=new DatabaseSync(db,{readOnly:true});
  try {
    const receipt=service.for("sales").submit("154",f.pub?{channel:"notes",base:"a",blob:"absent"}:args);
    await service.step();
    if (route==="post" || route==="lookup") await service.step();
    if (route==="lookup") await service.step();
    assert.deepEqual(errors,[]);
    assert.deepEqual(seen,f.pub?["absent"]:route==="denied"?[operation]:
      route==="post"?[operation,token]:[operation,token,args.payee]);
    const row=inspect.prepare("SELECT state_json, is_terminal FROM envelopes WHERE id=?").get(operation);
    const calls=inspect.prepare("SELECT * FROM local_calls").all();
    return {v1:receipt.status("v1"),v2:f.pub?null:receipt.status("v2"),
      state:JSON.parse(row.state_json),terminal:!!row.is_terminal,calls};
  } finally {inspect.close();await service.close();}
}

for (const [name,text] of [["payout",payout],["payout-v2",payout2]]) {
  test(name+" · five selected refusal fields and two receipts before Writer delivery",async t=>{
    const f=await inspect(t,text);
    assert.equal(f.rows.length,7);
    assert.equal(f.report.explored.stores,9);
    const denied=f.rows.filter(r=>r.event==="Approvals.check::Denied");
    assert.deepEqual(denied.map(r=>[r.field.view,...r.field.to].join(".")),
      ["v1.status","v1.receipt","v2.status","v2.receipt","v2.entry"]);
    assert.ok(denied.every(r=>r.examples.length===2 && r.claim.cells[0].variant==="Declined" &&
      r.examples.every(e=>e.state.value.tag==="Declined" && !e.caller.waiting)));
    const refusal=await ticket(f,"denied");
    assert.deepEqual(refusal,{state:{tag:"Returned",value:{tag:"Declined"}},terminal:true,calls:[],
      v1:{status:"Declined",receipt:none},v2:{status:"Declined",receipt:none,entry:none}});
    for (const [route,kind] of [["post","Bank.post::Posted"],["lookup","Bank.lookup::Found"]]) {
      const {examples,claim,field}=f.rows.find(r=>r.event===kind);
      assert.deepEqual(field,{view:"v2",to:["receipt"],type:"Option"});
      assert.equal(claim.cells[0].stored,"saved.posting");
      assert.deepEqual(claim.cells[0].value,{key:"input"});
      assert.deepEqual(claim.cells[0].call.shared,["sent.item.posting"]);
      const [base]=examples, alt=examples.find(e=>e.change?.kind==="reply");
      const earlier=examples.find(e=>e.change?.kind==="earlier");
      assert.notEqual(base.shown.value,alt.shown.value);
      assert.deepEqual(base.inputs.slice(0,-1),alt.inputs.slice(0,-1));
      assert.deepEqual(earlier.inputs.at(-1),base.inputs.at(-1));
      assert.notEqual(earlier.inputs[1].event.payload,base.inputs[1].event.payload);
      assert.deepEqual(base.shown,earlier.shown);
      assert.equal(examples.some(e=>e.reboots.length),route==="lookup");
      for (const e of examples) {
        assert.equal(e.caller.waiting.subject.posting,e.inputs.at(-1).event.payload);
        assert.equal(e.state.value.posting,e.caller.waiting.subject.posting);
        assert.deepEqual(e.shown,some(e.state.value.posting));
      }
      const view=await ticket(f,route);
      assert.equal(view.state.tag,"Recording");
      assert.equal(view.terminal,false);
      assert.deepEqual(view.v1,{status:"Pending",receipt:none});
      assert.deepEqual(view.v2,{status:"Posted",receipt:some(bankPost),entry:none});
      assert.equal(view.calls.length,1);
      const [call]=view.calls;
      assert.equal(call.caller,operation);
      assert.equal(call.answer_json,null);
      assert.equal(call.wait_tag,"Recording");
      assert.deepEqual(JSON.parse(call.subject_json),{payment:{...args,operation,fee:303,net:30000},posting:bankPost});
    }
  });
}

test("an absent object really returns Missing, with no revision and no queued publication",async t=>{
  for (const variant of ["Missing","Cancelled"]) {
    const f=await inspect(t,publish.replace("Absent => return Missing","Absent => return "+variant));
    assert.equal(f.rows.length,2);
    assert.ok(f.rows.every(r=>r.state==="Inspecting" && r.event==="Objects.inspect::Absent" &&
      r.claim.cells[0].variant===variant && r.examples.some(e=>e.change?.kind==="earlier")));
    assert.deepEqual(await ticket(f,"absent"),{v1:{status:variant,revision:none},v2:null,
      state:{tag:"Returned",value:{tag:variant}},terminal:true,calls:[]});
  }
});

test("a swapped visible identifier and a swapped queued identifier are different changes",async t=>{
  for (const [text,read,queued,key] of [
    [payout2.replace("Some(s.posting)","Some(s.authorization)"),token,bankPost,"saved.authorization"],
    [payout2.replace("posting: posting","posting: payee"),bankPost,args.payee,"input"],
  ]) {
    const f=await inspect(t,text);
    for (const row of f.rows.filter(r=>r.event.startsWith("Bank."))) {
      const [cell]=row.claim.cells;
      assert.deepEqual(cell.call.shared,[]);
      assert.equal(cell.value.key,key);
      const [base]=row.examples, alt=kind=>row.examples.find(e=>e.change?.kind===kind);
      assert.equal(base.shown.value===alt("reply").shown.value,read===token);
      assert.equal(base.shown.value===alt("earlier").shown.value,read===bankPost);
      assert.equal(base.caller.waiting.subject.posting===alt("reply").caller.waiting.subject.posting,queued===args.payee);
    }
    const view=await ticket(f,"post");
    assert.deepEqual(view.v2,{status:"Posted",receipt:some(read),entry:none});
    assert.equal(JSON.parse(view.calls[0].subject_json).posting,queued);
    assert.doesNotMatch(f.lines.join("\n"),/Ledger.record receives/);
  }
});

test("a literal Some in just one refusal arm is different from absence",async t=>{
  const source=payout.replace('Declined => Current { status: "Declined", receipt: None',
    'Declined => Current { status: "Declined", receipt: Some("rejected")');
  const f=await inspect(t,source), result=await ticket(f,"denied");
  assert.deepEqual(result.v1.receipt,none);
  assert.deepEqual(result.v2.receipt,some("rejected"));
  assert.match(f.lines.join("\n"),/Denied → Returned\(Declined\) · v2.receipt = Some\("rejected"\)/);
});

test("changing an outcome bit, match table, saved value, option or public term invalidates the equation",async t=>{
  const f=fixture(t,payout2),p=await enforcedProgram(gamma,f.file);
  const job=(op,view,key)=>{
    const h=f.plan.handlers.find(h=>h.event===op);
    return {state:h.from,event:op,line:h.line,field:{view,to:[key],type:key==="status"?"String":"Option"}};
  };
  const status=job("Approvals.check::Denied","v2","status");
  const receipt=job("Bank.post::Posted","v2","receipt");
  const check=(j,plan=f.plan,projection=f.projection,proposal)=>taskReadRule(plan,p,projection,j,proposal);
  const label=check(status).claim.cells;
  assert.throws(()=>check(status,f.plan,f.projection,[{...label[0],variant:"Cancelled"}]),/conflicting/);
  const posted=check(receipt).claim.cells;
  assert.throws(()=>check(receipt,f.plan,f.projection,[{...posted[0],value:{key:"saved.authorization"}}]),/conflicting/);
  for (const [j,mutate] of [
    [status,r=>delete r.updates["saved.#is_Cancelled"]],
    [status,r=>r.updates["saved.#is_Paid"]="true"],
    [status,r=>r.views.fields["v2.status"]="0"],
    [status,(_,h,projection)=>projection.views["v2.status"].Returned.Declined="Paid"],
    [status,(_,h,projection)=>delete projection.views["v2.status"].Returned.Cancelled],
    [receipt,(r,h)=>r.updates["saved.posting"]=h.vars["saved.authorization"]],
    [receipt,r=>delete r.views.fields["v2.receipt.#isSome"]],
    [receipt,r=>r.views.fields["v2.receipt.#isSome"]="false"],
    [receipt,(r,h)=>r.views.fields["v2.receipt.#Some"]=h.vars["start.operation"]],
    [receipt,r=>r.sends[0].operation="Bank.post"],
    [receipt,r=>r.sends=[]],
  ]) {
    const plan=structuredClone(f.plan), projection=structuredClone(f.projection);
    const h=plan.handlers.find(h=>h.event===j.event);
    mutate(h.routes[0],h,projection);
    assert.throws(()=>check(j,plan,projection));
  }
  const local=job("Ledger.record::Recorded","v2","status");
  assert.throws(()=>check(local),/Invalid remote/);
  assert.throws(()=>check(receipt,f.plan,f.projection,[]),/Missing task outcome/);
});

test("the task, Writer digest, every field, its proof and its linked replay travel together",async t=>{
  const {report,digest}=await inspect(t,payout2);
  assert.deepEqual(checkedTaskReads(report,"different source"),[]);
  assert.deepEqual(checkedTaskReads(report,digest,"different writer"),[]);
  for (const mutate of [
    r=>r.rows.pop(),
    r=>r.rows[1].proof.expected.pop(),
    r=>r.rows[2].status="open",
    r=>r.rows[3].field.to=["different"],
    r=>r.rows[4].examples[0].shown=some(""),
    r=>r.rows[5].claim.cells[0].call.shared=[],
    r=>r.rows[5].examples[0].caller.waiting.subject.posting="wrong",
    r=>r.rows[6].examples[0].inputs.at(-1).event.claimGen++,
    r=>r.rows[6].examples[0].caller.writer="other",
    r=>r.writer="other",
  ]) {
    const stale=structuredClone(report);
    mutate(stale);
    assert.deepEqual(checkedTaskReads(stale,digest),[]);
    assert.deepEqual(taskReadLines(stale,digest),[]);
  }
});

test("a missing or ambiguous Writer gives no replay and a rejected call cannot supply an example",async t=>{
  const f=fixture(t,payout2,false);
  const missing=await f.run();
  assert.equal(missing.status,"unverified");
  assert.match(missing.error,/No matching local peer/);
  const text=read(payFolder,"writer");
  writeFileSync(f.writer,text);
  writeFileSync(join(f.dir,"second.gamma"),text);
  const ambiguous=await f.run();
  assert.equal(ambiguous.status,"unverified");
  assert.match(ambiguous.error,/Multiple matching peers/);
  assert.equal(checkedTaskReads(await f.run(undefined,f.writer),f.digest).length,7);
  assert.deepEqual(checkedTaskReads(await f.run(undefined,f.file),f.digest),[]);
  const refused=fixture(t,payout2.replace("payment: payment(operation, payee",'payment: payment("other", payee'));
  const report=await refused.run(), proven=checkedTaskReads(report,refused.digest);
  assert.equal(proven.length,5);
  assert.ok(proven.every(r=>r.event==="Approvals.check::Denied"));
  assert.ok(report.rows.filter(r=>r.event.startsWith("Bank.")).every(r=>r.status==="open" && /Missing a committed/.test(r.reason)));
});

test("a changed terminal value or Writer queue in SQLite retires every task answer",async t=>{
  const f=fixture(t,payout2), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let mutate;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    if (result.state.tag===mutate[0]) this.db.exec(mutate[1]);
    return result;
  });
  for (mutate of [
    ["Recording","UPDATE local_calls SET subject_json=json_set(subject_json,'$.posting','unrelated')"],
    ["Recording","UPDATE local_calls SET answer_json='{}'"],
    ["Returned","UPDATE envelopes SET state_json=json_set(state_json,'$.value.tag','Cancelled')"],
  ]) {
    const report=await f.run();
    assert.equal(report.status,"disagreement",report.error);
    assert.match(report.error,/waiting local call|changed the task state/);
    assert.deepEqual(checkedTaskReads(report,f.digest),[]);
    assert.deepEqual(taskReadLines(report,f.digest),[]);
  }
});

test("a generated view that returns the permit in place of the receipt disagrees despite the right label",async t=>{
  const {file,writer,rows}=await inspect(t,payout2);
  const row=rows.find(r=>r.event==="Bank.post::Posted");
  const sample=row.examples.find(e=>e.change?.kind==="reply");
  const p=await enforcedProgram(gamma,file);
  const fresh=await beforeHandoff(gamma,file,await enforcedProgram(gamma,file,p),writer);
  assert.notEqual(sample.state.value.authorization,sample.state.value.posting);
  let frame;
  const path=sample.inputs.map(input=>{
    const step=directReplyStep(p,frame,input,new Set());
    frame=step.frame;
    return step;
  });
  const wrong={...fresh,views:{...fresh.views,v2:s=>({...fresh.views.v2(s),receipt:some(s.value.authorization)})}};
  await assert.rejects(replayTaskReads(wrong,path,[row.claim],0),
    e=>e instanceof RequestMismatch && /Different public task field v2.receipt/.test(e.message));
});

test("task equations cover only their own remote fields and never a later local delivery",async t=>{
  const f=fixture(t,payout), p=await enforcedProgram(gamma,f.file);
  const evidence=JSON.parse(JSON.stringify(await f.run()));
  const measure=()=>countReplies(f.plan,p,{replyTaskReads:evidence});
  const r=measure();
  assert.equal(r.totals.task,7);
  const local=r.answers.filter(a=>a.event==="Ledger.record::Recorded");
  assert.equal(local.length,5);
  assert.ok(local.every(a=>a.method==="open"));
  assert.match(coverageLines(r,f.digest).join("\n"),/7 at the task before local delivery/);
  evidence.writer+="x";
  assert.equal(measure().totals.task,0);
});

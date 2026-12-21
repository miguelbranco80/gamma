// The paired checks run on ordinary standalone sources. The oracles
// below name the expected outcomes independently of proposal generation.
import assert from "node:assert/strict";
import {copyFileSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {replyRows} from "../../compiler/bin/model/decision-replies.mjs";
import {remoteLines,replyGroups} from "../../compiler/bin/model/remote-rule-text.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {branches} from "../../compiler/bin/model/decision-rows.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {checkRemotePeerExample} from "../../compiler/bin/model/remote-peer.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {fixture} from "./choice-cases.mjs";
import {auditPeer,corpus,gamma,inspectPeer,solvePeer,source} from "./remote-peer-audit.mjs";

const clone=x=>JSON.parse(JSON.stringify(x));
const method=(rows,event)=>rows.find(r=>r.claim.event===event);
const watch="Storage.watch::Confirmed", posted="Bank.post::Posted";
const one=(item,event)=>item.handlers.find(h=>h.event===event);
const value=(cell,field)=>cell.values.find(v=>v.field===field).value;

async function edit(t,name,change,peer="payout-v2") {
  const original=source(name), {file,dir}=fixture(t,change(readFileSync(original,"utf8")));
  copyFileSync(join(dirname(original),"protocol.gamma"),join(dir,"protocol.gamma"));
  const target=join(dir,"peer.gamma");
  copyFileSync(source(peer),target);
  return {file,dir,target,...await inspectPeer(file,target)};
}

async function sample(entry,event) {
  const h=one(entry,event), result=entry.bound.rule(h), gaps=new Set();
  if (entry.dir) solvePeer(entry.dir,entry.handlers.indexOf(h),result);
  const examples=await entry.bound.examples(h,result.claim,gaps);
  return {...result,examples:clone(examples)};
}

test("every declared paired remote handler has a solved query and a fresh committed example per case",async()=>{
  let handlers=0,examples=0,reopenings=0;
  for (const name of corpus) {
    const result=await auditPeer(source(name)), {rows}=result;
    handlers+=rows.length;
    examples+=rows.flatMap(r=>r.examples).length;
    assert.equal(rows.length,{payout:9,"payout-v2":9,writer:5,publish:3,indexer:9}[name]);
    for (const {claim,examples} of rows) for (const e of examples) {
      assert.equal(e.reboots.length,Number(claim.event.endsWith("::UncertainCrash")));
      if (e.reboots.length) {
        reopenings++;
        assert.equal(e.source.readonly,false);
        assert.equal(e.request.status,"Dispatched");
        assert.equal(e.reboots[0].attemptId,e.source.attemptId);
      }
      if (e.request) {
        assert.equal(e.request.attemptId,e.source.attemptId+1);
        assert.equal(e.request.timeoutMs,5000);
      }
      if (claim.event.endsWith("::TimedOut")) assert.equal(e.inputs.at(-1).atMs-e.inputs.at(-2).atMs,5000);
    }
    if (name.startsWith("payout")) {
      const key=name==="payout"?"permit":"authorization";
      for (const event of [posted,"Bank.lookup::Found"]) {
        const {claim,examples:[e]}=method(rows,event);
        const payment={...e.context,fee:Math.floor(e.context.gross/100)};
        payment.net=payment.gross-payment.fee;
        const posting=e.inputs.at(-1).event.payload;
        assert.equal(claim.cells[0].queue.kind,"local");
        const text=branches(event,claim).join("\n");
        assert.match(text,/queue Ledger\.record \(local\)/);
        assert.doesNotMatch(text,/timeout =/);
        assert.equal(claim.cells[0].values.some(v=>v.field==="timeout"),false);
        assert.deepEqual(e.state,{tag:"Recording",value:{[key]:e.inputs[1].event.payload,posting}});
        assert.deepEqual(e.caller.waiting.subject,{payment,posting});
        assert.equal(e.request,undefined);
      }
    }
    if (name==="publish") {
      const [e]=method(rows,"Objects.inspect::Present").examples;
      assert.deepEqual(e.caller.waiting.subject,e.context);
      assert.equal(e.caller.waiting.operation,"Catalog.publish");
      assert.deepEqual(method(rows,"Objects.inspect::Absent").examples[0].state,{tag:"Returned",value:{tag:"Missing"}});
    }
    if (name==="indexer") {
      const head=method(rows,"Repository.current::Head");
      assert.deepEqual(head.examples.map(e=>e.request.payload.accept),[true,false]);
      for (const e of head.examples) {
        const q=e.request.payload;
        assert.equal(q.observed,e.inputs.at(-1).event.payload);
        assert.equal(q.accept,q.edit.base===q.observed);
      }
    }
    if (name==="indexer" || name==="writer") {
      const {examples,claim}=method(rows,name==="writer"?watch:"Repository.find::Known");
      if (name==="writer") {
        const text=branches(watch,claim).join("\n");
        assert.ok(text.indexOf("reply to Ledger.record")>=0);
        assert.ok(text.indexOf("reply to Ledger.record")<text.indexOf("queue Storage.watch"));
        assert.match(text,/answer\.entry = input\.entry/);
      }
      const [advance,final,retry]=examples;
      assert.deepEqual(advance.state.value,{head:advance.assigned[1].subject,tail:{tag:"None"}});
      assert.deepEqual(advance.request.payload[name==="writer"?"item":"edit"],advance.assigned[1].subject);
      assert.deepEqual(final.state,{tag:"Complete"});
      assert.ok(final.terminal && !final.request);
      for (const e of [final,advance]) {
        assert.equal(e.resumed.owner,e.assigned[0].owner);
        assert.deepEqual(e.resumed.answer,e.inputs.at(-1).event.payload);
        assert.equal(e.resumed.state.value.tag,name==="writer"?"Paid":"Published");
      }
      if (name==="writer") {
        assert.notEqual(advance.resumed.answer.posting,advance.resumed.answer.operation);
        assert.equal(retry.resumed,undefined);
        assert.deepEqual(retry.state,retry.prior);
        assert.deepEqual(retry.request.payload,retry.source.payload);
        assert.equal(result.bound.peer.selection,"latest version");
        assert.equal(result.bound.peer.task,inductionPlan(gamma,source("payout-v2")).digest);
      }
    }
  }
  assert.deepEqual([handlers,examples,reopenings],[35,39,4]);
});

test("a source edit changes the fee on the queued subject without exposing a new saved field",async t=>{
  const entry=await edit(t,"payout",s=>s.replace("gross / 100","gross / 10"),"writer");
  const {claim,examples:[e]}=await sample(entry,posted);
  const cell=claim.cells[0], gross=e.context.gross;
  assert.deepEqual(value(cell,"sent.item.payment.fee").formula,["/",["field","start.gross","number"],10]);
  assert.equal(e.caller.waiting.subject.payment.net,gross-Math.trunc(gross/10));
  assert.deepEqual(Object.keys(e.state.value).sort(),["permit","posting"]);
  for (const edit of [c=>c.values.pop(),c=>value(c,"sent.item.payment.fee").formula[2]=100,
    c=>value(c,"saved.posting").key="saved.permit",c=>c.queue.kind="read"]) {
    const changed=clone(claim.cells);
    edit(changed[0]);
    assert.throws(()=>entry.bound.rule(one(entry,posted),changed));
  }
  const changed=clone(e);
  changed.caller.waiting.subject.posting+="?";
  assert.throws(()=>checkRemotePeerExample(claim,changed,entry.plan.digest),RequestMismatch);
});

test("one shared handler can fit on the page without losing a changed timeout or field",async t=>{
  async function displays(f,target) {
    const r=await remoteRules(gamma,f,undefined,undefined,undefined,target);
    assert.equal(r.totals?.complete,5,r.error??JSON.stringify(r.rows?.map(x=>x.reason)));
    const short=replyRows({remoteRules:r},r.digest,[]).byState.get("Writing");
    const full=remoteLines(r,r.digest);
    return {rows:r.rows.slice(0,3),texts:[short,full].map(lines=>lines.join("\n"))};
  }
  const {rows,texts}=await displays(source("writer"));
  assert.deepEqual(rows.map(x=>x.examples[0].request.timeoutMs),[5000,5000,5000]);
  for (const text of texts) {
    assert.match(text,/Storage\.write::\{Submitted \| TimedOut \| UncertainCrash\}/);
    assert.match(text,/sent\.item\.payment copies currency, fee, gross, net, operation, payee from saved\.head\.payment/);
    assert.match(text,/sent\.item\.posting = saved\.head\.posting/);
    assert.match(text,/timeout = 5s/);
  }
  for (const change of [
    r=>r.claim.cells[0].values.at(-1).value.literal=4000,
    r=>r.claim.cells[0].options.pop(),r=>r.claim.cells[0].unknown.push("x"),
    r=>r.claim.boundary.emits=true,r=>r.claim.line++,r=>r.claim.state+="2",
    r=>r.claim.fresh={liveFlag:"x"},r=>r.claim.event="Other.write::TimedOut",
    r=>r.claim.cells[0].reply={before:1},
  ]) {
    const copy=clone(rows);
    change(copy[1]);
    assert.equal(replyGroups(copy).length,3);
  }
  const changed=clone(rows);
  value(changed[1].claim.cells[0],"sent.item.payment.fee").key="saved.head.payment.net";
  assert.equal(replyGroups(changed).length,3);
  const text=branches("TimedOut",changed[1].claim).join("\n");
  assert.match(text,/sent\.item\.payment\.fee = saved\.head\.payment\.net/);
  assert.doesNotMatch(text,/sent\.item\.payment copies currency, fee/);
  const {file,target}=await edit(t,"writer",s=>s.replace("on Storage.write::{Submitted | TimedOut | UncertainCrash}",`
    on Storage.write::TimedOut => {
      send Storage.watch(batch, s.head, timeout: 4s)
      enter Watching { head: s.head, tail: s.tail }
    }
    on Storage.write::{Submitted | UncertainCrash}`));
  const split=await displays(file,target);
  assert.equal(method(split.rows,"Storage.write::TimedOut").examples[0].request.timeoutMs,4000);
  for (const output of split.texts) {
    assert.doesNotMatch(output,/Storage\.write::\{/);
    const result=output.split("Storage.write::TimedOut")[1].split("Storage.write::")[0];
    assert.match(result,/timeout = 4s/);
    assert.match(output,/timeout = 5s/);
  }
});

test("a local answer after a send, an earlier caller release and tampered certificates",async t=>{
  const entry=await edit(t,"writer",s=>s.replace("reply Ledger.record(s.head, receipt)","")
    .replace("enter Watching { head: next, tail: None }",
      "reply Ledger.record(s.head, receipt)\n            enter Watching { head: next, tail: None }")
    .replace("None => enter Complete","None => { reply Ledger.record(s.head, receipt) enter Complete }"),"payout");
  const {claim,examples}=await sample(entry,watch);
  assert.equal(claim.peer.selection,"explicit");
  assert.equal(claim.peer.task,inductionPlan(gamma,entry.target).digest);
  assert.deepEqual(claim.cells.map(c=>c.reply?.before),[1,0,undefined]);
  const text=branches(watch,claim).join("\n");
  assert.ok(text.indexOf("queue Storage.watch")>=0);
  assert.ok(text.indexOf("queue Storage.watch")<text.indexOf("reply to Ledger.record"));
  const h=one(entry,watch);
  for (const bad of [
    xs=>xs.pop(),xs=>delete xs[0].reply,xs=>xs[0].reply.before=0,xs=>xs[1].reply.values.pop(),
    xs=>value(xs[0].reply,"subject.posting").key="input.entry",
    xs=>value(xs[0].reply,"answer.entry").key="input.posting",xs=>xs[2].reply=xs[0].reply,
    xs=>xs[0].options=[],xs=>value(xs[0],"sent.item.posting").key="saved.head.posting"
  ]) {
    const cells=clone(claim.cells);
    bad(cells);
    assert.throws(()=>entry.bound.rule(h,cells));
  }
  for (const bad of [e=>e.assigned.reverse(),e=>e.resumed.owner=e.assigned[1].owner,
    e=>e.resumed.answer.entry+="!",e=>delete e.resumed,e=>e.bound="stale",e=>e.request.payload.item.posting+="?",
    e=>e.schedule.nextAttemptId++,e=>e.schedule.handoffAtMs--,e=>delete e.schedule,
    e=>e.inputs.at(-1).event.payload.operation="other",e=>e.target.i=1]) {
    const example=clone(examples[0]);
    bad(example);
    assert.throws(()=>checkRemotePeerExample(claim,example,entry.plan.digest),RequestMismatch);
  }
  const raw=clone(h);
  delete raw.routes[0].localAnswers;
  assert.throws(()=>entry.bound.rule(raw),/Incomplete paired handler/);
  const standard=inductionPlan(gamma,entry.file);
  const replies=one(standard,watch).routes.map(r=>r.localAnswers);
  assert.deepEqual(replies,h.routes.map(r=>r.localAnswers));
  assert.deepEqual(replies.flatMap(row=>row?.map(a=>a.before)??[]),[1,0]);
});

test("a missing sample keeps the entire row open, an impossible exit requires its own unsat result",async t=>{
  for (const [change,reason] of [
    [s=>s.replace("head: head, tail: tail","head: head, tail: None"),/completion would disagree/],
    [s=>s.replace("reply Ledger.record(s.head, receipt)",
      "reply Ledger.record(s.head, receipt with { entry: receipt.posting })"),/echoed reply/]
  ]) {
    const entry=await edit(t,"writer",change);
    const h=one(entry,watch), result=entry.bound.rule(h), gaps=new Set();
    solvePeer(entry.dir,0,result);
    assert.equal(result.claim.cells.length,3);
    await assert.rejects(entry.bound.examples(h,result.claim,gaps),/of 3 assigned reply cases/);
    assert.match([...gaps].join(" "),reason);
  }
  const disabled=await edit(t,"writer",s=>s.replace("if matches(s.head, receipt)","if false"));
  const proof=await sample(disabled,watch);
  assert.deepEqual(proof.expected,["sat","unsat","unsat","unsat"]);
  assert.deepEqual(proof.excluded.map(r=>r.index),[0,1]);
  assert.deepEqual(proof.examples.map(e=>e.index),[2]);
  await assert.rejects(inspectPeer(source("writer"),source("publish")),/opposite role/);
});

test("a Writer arm is checked against its actual deadline, including on a delayed reply",async t=>{
  const entry=await edit(t,"writer",s=>s.replace("state Watching(s) {",
    "state Watching(s) after 10s => Stop {\n    on Stop => enter Complete"));
  for (const [tag,due] of [["Submitted",10000],["TimedOut",15000]]) {
    const proof=await sample(entry,"Storage.write::"+tag);
    assert.deepEqual(proof.claim.cells[0].arm,{event:"Stop",delayMs:10000});
    assert.deepEqual(proof.examples[0].timers,[{name:"Stop",due}]);
  }
});

for (const mode of ["transport","caller","queue","answer","cold image"]) test("a changed "+mode+" invalidates the paired replay",async t=>{
  const task=mode==="caller";
  const entry=await inspectPeer(source(task?"payout":"writer"));
  const h=one(entry,task?posted:watch), {claim}=entry.bound.rule(h);
  const proto=SqliteGammaStore.prototype, original=proto.claimPendingOutbox, close=proto.close, dispatch=proto.dispatchEvent;
  let changed=0;
  if (mode==="transport") t.mock.method(proto,"claimPendingOutbox",function(...args){
    const rows=original.apply(this,args);
    if (rows[0]?.kind==="Storage.watch") { rows[0].payload.item.posting="host"; changed++; }
    return rows;
  });
  else if (mode==="cold image") t.mock.method(proto,"close",function(){
    if (this.bootId==="writer-1") changed+=this.db.prepare("UPDATE local_calls SET answer_json=NULL WHERE answer_json IS NOT NULL").run().changes;
    close.call(this);
  });
  else t.mock.method(proto,"dispatchEvent",function(...args){
    const result=dispatch.apply(this,args);
    const sql={
      caller:"UPDATE local_calls SET subject_json=json_set(subject_json,'$.posting','other') WHERE batch IS NULL",
      queue:"UPDATE local_calls SET attempt_id=attempt_id+1 WHERE batch IS NOT NULL AND seq=2",
      answer:"UPDATE local_calls SET answer_json=json_set(answer_json,'$.entry','changed') WHERE answer_json IS NOT NULL"
    };
    changed+=this.db.prepare(sql[mode]).run().changes;
    return result;
  });
  await assert.rejects(entry.bound.examples(h,claim,new Set()),RequestMismatch);
  assert.ok(changed);
});

// An independent recipient with payout IDs distinct from postings and
// permits. It records both tasks before replying, then rejects the first
// handoff once so that neither side of the joint commit may be visible.
test("two ordinary callers, a mismatched receipt and a verifier veto",async t=>{
  const {bindings:{payoutMachine:m}}=await compile(gamma,source("payout-v2"));
  const {bindings:{writerMachine:w}}=await compile(gamma,source("writer"));
  const dir=mkdtempSync(join(tmpdir(),"gamma-peer-oracle-")), dbPath=join(dir,"pair.db");
  let store=new SqliteGammaStore({dbPath,bootId:"oracle",nowMs:()=>11});
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  let wrong=true, allow=false;
  const records=new Map(), verify=(item,answer)=>{
    assert.deepEqual(answer,records.get(item.payment.operation));
    return allow;
  };
  const queue=store.linkWriter(m,w,verify);
  const effects={
    execEmit(){assert.fail("Unexpected emission");},
    async execSend({kind,payload:q}) {
      if (kind==="Approvals.check") return {tag:"Granted",value:"credential"};
      if (kind==="Bank.post") return {tag:"Posted",value:"id/"+q.order.operation};
      if (kind==="Storage.write") {
        const {head,tail}=q;
        for (const item of [head,tail.value]) {
          const {operation,gross,fee,net}=item.payment;
          assert.equal(item.posting,"id/"+operation);
          assert.equal(fee,Math.floor(gross/100));
          assert.equal(net,gross-fee);
          records.set(operation,{operation,posting:item.posting,entry:"entry/"+operation});
        }
        return {tag:"Submitted"};
      }
      assert.equal(kind,"Storage.watch");
      const actual=records.get(q.item.payment.operation);
      return {tag:"Confirmed",value:wrong?{...actual,posting:"mismatch"}:actual};
    }
  };
  const caller=createRunner(m,store,effects), writer=createRunner(w,store,effects);
  for (const [id,gross] of [["first",12541],["second",609]]) {
    caller.create(id,{operation:id,payee:"shop/"+id,currency:"CHF",gross});
    await caller.pumpUntilQuiescent(id);
  }
  const batch=queue.flush();
  await writer.pump(batch);
  await writer.pump(batch);
  assert.equal(writer.getState(batch).state.value.head.posting,"id/first");
  wrong=false;
  const pending=()=>store.db.prepare("SELECT COUNT(*) AS n FROM local_calls WHERE answer_json IS NULL").get().n;
  await assert.rejects(writer.pump(batch),/Unconfirmed local evidence/);
  assert.equal(pending(),2);
  assert.equal(caller.getState("first").state.tag,"Recording");
  assert.equal(writer.getState(batch).state.value.tail.tag,"Some");
  allow=true;
  store.close();
  store=new SqliteGammaStore({dbPath,bootId:"second",nowMs:()=>15});
  store.linkWriter(m,w,verify);
  const restarted=createRunner(w,store,effects);
  await restarted.pump(batch);
  assert.equal(pending(),1);
  assert.equal(restarted.getState(batch).state.value.head.posting,"id/second");
  await restarted.pump(batch);
  assert.equal(pending(),0);
  assert.deepEqual(restarted.getState(batch).state,{tag:"Complete"});
  for (const id of ["first","second"])
    assert.deepEqual(store.getState(id).state.value,{tag:"Paid",value:records.get(id)});
});

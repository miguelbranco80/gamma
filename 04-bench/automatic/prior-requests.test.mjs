import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedPriorRequests,priorRequestLines,priorRequests} from "../../compiler/bin/model/prior-requests.mjs";
import {corpus,stripped} from "./bare.mjs";

const root=resolve(import.meta.dirname,"../.."), gamma=join(root,"compiler/bin/gamma");
const payout="04-bench/exp4-payments/payout-v2.gamma", publish="04-bench/exp5-publish/publish.gamma";
const read=file=>readFileSync(join(root,file),"utf8");
const arithmetic="gross / 100 + ((gross / 823457) / 990001 - (((gross - 1) / 823457) / 990001))";
const pivot=823457*990001;
function folder(t,source,names=[]) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-prior-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of names) copyFileSync(join(root,source,"..",name+".gamma"),join(dir,name+".gamma"));
  function add(source,name="candidate") {
    const file=join(dir,name+".gamma");
    writeFileSync(file,source);
    return file;
  }
  return {dir,add};
}

async function compare(before,after,out) {
  const result=await priorRequests(gamma,[join(root,before),after],{out});
  assert.equal(result?.status,"analyzed",JSON.stringify(result?.error));
  const rows=checkedPriorRequests(JSON.parse(JSON.stringify(result)),result.digests);
  assert.ok(rows.length);
  assert.equal(rows.length,result.rows.length);
  return {result,rows};
}

function verifyFiles(rows,out) {
  for (const row of rows) for (const {proof} of row.occurrences) {
    const file=join(out,proof.file);
    assert.equal(hash(readFileSync(file)),proof.digest);
    assert.deepEqual(execFileSync("z3",[file],{encoding:"utf8"}).trim().split(/\r?\n/),proof.expected);
  }
}

const controls=[
  [payout,4,9],["04-bench/exp2-payout/payout.gamma",6,24],[publish,2,3],
  ["compiler/starter/main.gamma",1,1],["04-bench/exp6-first-use/files/main.gamma",3,10],
  ["04-bench/exp6-first-use/print/main.gamma",2,8],["04-bench/exp6-first-use/rooms/main.gamma",3,6],
];

test("each direct predicate on the seven controls has a proof and a committed request",async t=>{
  for (const [file,count,occurrences] of controls) {
    const {dir}=folder(t,file),{rows}=await compare(file,join(root,file),dir);
    assert.equal(rows.length,count,file);
    assert.equal(rows.flatMap(r=>r.occurrences).length,occurrences,file);
    for (const row of rows) {
      assert.equal(row.status,"proved",JSON.stringify(row));
      assert.equal(row.example.prior.accepted,true);
      assert.ok(row.example.inputs.length);
    }
    verifyFiles(rows,dir);
  }
});

for (const [label,body] of [["doubled","gross / 50"],["one gross amount",arithmetic]]) {
  test("the helper and all four checks change together on "+label,async t=>{
    const {add,dir}=folder(t,payout,["protocol","writer"]);
    const file=add(read(payout).replace("gross / 100",body));
    const expected=["approved_order","post_order","lookup_order","ledger_order"];
    const args=expected.flatMap(n=>["--require","Send_"+n]);
    const own=JSON.parse(execFileSync(gamma,["verify",file,...args,"--json"],{encoding:"utf8",maxBuffer:4<<20}));
    assert.equal(own.status,"bounded");
    assert.deepEqual(own.sendAgreements.map(a=>a.name).sort(),expected.map(n=>"Send_"+n).sort());
    const {result,rows}=await compare(payout,file,dir);
    verifyFiles(rows,dir);
    assert.deepEqual(rows.map(x=>x.example?.prior.rule.name),expected);
    for (const r of rows) {
      assert.equal(r.status,"refused");
      assert.ok(r.occurrences.every(c=>c.proof.expected[2]==="sat"));
      const {inputs,context,request,baseline}=r.example;
      const gross=inputs[0].init.gross, old=Number(BigInt(gross)/100n);
      const fee=body===arithmetic?old+1:Number(BigInt(gross)/50n);
      if (body===arithmetic) assert.equal(gross,pivot);
      assert.equal(context.gross,gross);
      assert.equal((request.order??request.payment).fee,fee);
      assert.deepEqual(baseline.change,{path:r.mode==="local"?"payment.fee":"order.fee",before:old,after:fee});
      assert.ok(fee>old);
      assert.equal(r.example.writer,result.writer);
      assert.ok(result.writer);
    }
    const e={previousInduction:{digest:result.digests[0]},currentInduction:{digest:result.digests[1]},priorRequests:result};
    const lines=priorRequestLines(e,JSON.stringify,true);
    assert.equal(lines.length,1);
    assert.match(lines[0],/SQLite queued Approvals.check.*approved_order/);
    if (body===arithmetic) assert.ok(lines[0].includes(String(pivot)));
    assert.ok(lines[0].length<=126);
  });
}

test("a renamed and rewritten helper still meets the earlier policy even when the new contract is gone",async t=>{
  const {add}=folder(t,payout,["protocol","writer"]);
  const changed=stripped(payout).replace("gross / 100","(gross / 10) / 10").replaceAll("fee(","charge_for(");
  const {rows,result}=await compare(payout,add(changed));
  assert.deepEqual(rows.map(r=>r.status),Array(4).fill("proved"));
  assert.equal(result.excluded.length,1);
  assert.equal(result.excluded[0].name,"own_receipt");
  assert.deepEqual(checkedPriorRequests(result,result.digests.toReversed()),[]);
  for (const mutate of [r=>r.occurrences.pop(),r=>r.example.request.order.fee++,r=>delete r.example,
     r=>r.occurrences[0].proof.expected[2]="sat",r=>r.rules[0].name="other"]) {
    const changed=structuredClone(result);
    mutate(changed.rows[0]);
    assert.deepEqual(checkedPriorRequests(changed,result.digests),[]);
  }
  const stale=await priorRequests(gamma,[join(root,payout),add(changed,"stale")],{digests:["stale",result.digests[1]]});
  assert.equal(stale.status,"disagreement");
});

test("20 of 21 request checks survive removal of every candidate contract",async t=>{
  const {dir}=folder(t,publish), bare=join(dir,"bare");
  corpus(bare);
  const answers=[];
  for (const [source,count,n] of controls) {
    const {rows}=await compare(source,join(bare,source));
    assert.equal(rows.length,count);
    assert.equal(rows.flatMap(r=>r.occurrences).length,n);
    answers.push(...rows);
  }
  const failures=answers.filter(r=>r.status!=="proved");
  assert.equal(failures.length,1);
  const [send]=failures;
  assert.equal(send.operation,"Catalog.publish");
  assert.equal(send.status,"refused");
  assert.equal(send.example.prior.rule.name,"original_edit");
  assert.notEqual(send.example.context.blob,send.example.request.blob);
  assert.equal(send.example.inputs.at(-1).event.kind,"Objects.inspect::Present");
  assert.equal(send.example.inputs.at(-1).event.payload,send.example.request.blob);
  assert.equal(send.example.baseline,undefined);
});

test("putting back only the incoming guard recovers the outgoing proof",async t=>{
  const {add}=folder(t,publish,["protocol","indexer"]);
  const incoming=read(publish).split("\n").find(line=>line.includes("enforce inspect_result "));
  const file=add(stripped(publish)+"\ncontract {\n"+incoming+"\n}\n");
  const {rows,result}=await compare(publish,file);
  assert.deepEqual(rows.map(r=>r.status),["proved","proved"]);
  assert.equal(result.afterAdmission.sites[0].event,"Objects.inspect::Present");
  assert.equal(rows[1].example.context.blob,rows[1].example.request.blob);
});

test("no confirmation from an empty search or a missing Writer",async t=>{
  const {add}=folder(t,payout,["protocol"]);
  const {result,rows}=await compare(payout,add(stripped(payout)));
  assert.ok(result.examples.error);
  assert.ok(rows.every(x=>x.status==="open" && !x.example));
});

const parcel=`module Parcel
version 1
type Quantity = Int where self > 0 && self < 50
external Desk {
  send readonly weigh(batch: String, units: Int, timeout: Duration) -> OK | TimedOut
}
states v1 { Waiting terminal Done }
machine Parcel(batch: String, amount: Quantity) uses Desk {
  init() => {
    send Desk.weigh(batch, amount, timeout: 5s)
    enter Waiting
  }
  state Waiting {
    on Desk.weigh::OK => enter Done
    on Desk.weigh::TimedOut => {
      send Desk.weigh(batch, amount + 0, timeout: 5s)
      enter Waiting
    }
  }
}
contract {
  enforce check on Desk.weigh(owner, units) => owner == batch && units == amount
  enforce cap on Desk.weigh(owner, units) => units < 50
}
`;
test("a retry can break one of two earlier checks on the same operation",async t=>{
  const {add}=folder(t,payout), old=add(parcel,"old");
  const candidate=parcel.replace("amount + 0","if amount == 43 { 9 } else { amount }").split("contract {")[0];
  const q=await priorRequests(gamma,[old,add(candidate)]);
  const [row]=checkedPriorRequests(q,q.digests);
  assert.deepEqual(row.rules.map(r=>r.name),["check","cap"]);
  assert.deepEqual(row.occurrences.map(r=>r.status),["proved","open"]);
  assert.equal(row.example.prior.rule.name,"check");
  assert.equal(row.example.inputs[1].event.kind,"Desk.weigh::TimedOut");
  assert.equal(row.example.inputs[1].atMs,5000);
  assert.deepEqual(row.example.baseline.change,{path:"units",before:43,after:9});
});

test("a refusal needs a real candidate queue entry and a proof needs an active operation",async t=>{
  const {add}=folder(t,payout), old=add(parcel,"old");
  const keep=parcel.replace("amount + 0","if amount == 43 { 9 } else { amount }");
  const impossible=parcel.replace("units < 50","units > 100");
  const removed=parcel.replace(/    send Desk\.weigh\(.+$/mg,"");
  for (const source of [keep,impossible,removed]) {
    const q=await priorRequests(gamma,[old,add(source)]);
    const [row]=checkedPriorRequests(q,q.digests);
    assert.equal(row.status,"open");
    assert.equal(row.example,undefined);
    if (source===keep) assert.deepEqual(row.occurrences.map(x=>x.status),["proved","open"]);
    if (source===impossible) assert.deepEqual(row.occurrences.map(x=>x.status),["proved","proved"]);
    if (source===removed) assert.equal(row.occurrences.length,0);
  }
});

test("a changed lookup prefix cannot hide in another program's literal numbering",async t=>{
  const {add}=folder(t,payout);
  const base=`module Archive
version 1
external Data { send readonly fetch(code: String, label: String, timeout: Duration) -> Found | TimedOut }
states v1 { Looking terminal Done }
machine Archive(key: String) uses Data {
 init() => {
   send Data.fetch("id/" + key, "later", timeout: 5s)
   enter Looking
 }
 state Looking {
   on Data.fetch::{Found | TimedOut} => enter Done
 }
}
contract { enforce required on Data.fetch(code, label) => label == "later" && code == "id/" + key }
`;
  const old=add(base,"old"),body=base.split("contract {")[0];
  for (const [text,path] of [[body,null],[body.replace('"id/" + key','"other/" + key'),"code"],
    [body.replace('"later"','"id/"'),"label"]]) {
    const q=await priorRequests(gamma,[old,add(text)]);
    const [row]=checkedPriorRequests(q,q.digests);
    assert.equal(row.status,path?"refused":"proved");
    assert.equal(row.example.prior.accepted,!path);
    if (path) {
      assert.equal(row.example.baseline.change.path,path);
      assert.equal(row.example.prior.rule.name,"required");
    }
  }
});

test("the brief review names the payment once and retires an unrelated build",t=>{
  const {add,dir}=folder(t,payout,["protocol","writer"]);
  const file=add(read(payout).replace("gross / 100",arithmetic));
  const out=join(dir,"result");
  const run=spawnSync(gamma,["review",join(root,payout),file,"--brief","--out",out],
    {encoding:"utf8",maxBuffer:16<<20});
  assert.equal(run.status,1,run.stderr);
  assert.match(run.stdout,/CHANGED/);
  assert.match(run.stdout,/815223253457.*Approvals\.check.*order\.fee 8152232534 → 8152232535.*approved_order/);
  assert.doesNotMatch(run.stdout,/pending\[0\]\.payload\.order\.fee/);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  const e=report.evidence,rows=e.priorRequests.rows;
  assert.equal(rows.filter(r=>r.status==="refused").length,4);
  verifyFiles(rows,out);
  // A different raw change must remain visible beside the earlier check.
  const copy=structuredClone(report);
  copy.evidence.proof.change.path="pending[0].payload.order.net";
  assert.match(brief(copy),/pending\[0\]\.payload\.order\.net/);
  e.previousExecutions.program.digest="different";
  assert.doesNotMatch(brief(report),/approved_order/);
  assert.match(brief(report),/pending\[0\]\.payload\.order\.fee/);
});

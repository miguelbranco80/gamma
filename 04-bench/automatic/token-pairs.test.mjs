// Source alone must supply both the question and its two examples.
// The separate SQLite hosts below use their own clocks, keys and inputs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { beforeHandoff } from "../../compiler/bin/model/scripted-peer.mjs";
import { tokenPairs, tokenPairLines } from "../../compiler/bin/model/token-pairs.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { stripped } from "./bare.mjs";
import { matrix, ship, warehouse } from "./token-matrix.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const solve = input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000}).trim().split(/\r?\n/);
const field = (r,k)=>r.rows.find(x=>x.field===k);

async function sample(t,source,helper) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-write-pair-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  if (helper) writeFileSync(join(dir,"approval.gamma"),helper);
  if (source.includes("./protocol.gamma")) for (const name of ["writer","protocol"])
    writeFileSync(join(dir,name+".gamma"),stripped("04-bench/exp4-payments/"+name+".gamma"));
  const x = await exchanges(gamma,file,undefined,dir);
  assert.equal(x?.status,"analyzed",x?.error);
  const prior = await program(gamma,file);
  const p = await beforeHandoff(gamma,file,await enforcedProgram(gamma,file,prior));
  const plan = inductionPlan(gamma,file,p.info.digest,{exchange:true});
  const report = x.tokenPairs;
  assert.equal(report?.status,"analyzed",report?.error);
  assert.ok(report.explored.replays<=report.bounds.replays && report.explored.decisions<=report.bounds.decisions);
  const e = {current:{status:"analyzed"},currentInduction:{status:"proved",digest:plan.digest},
    currentExecutions:{status:"sampled",program:p.info},currentExchanges:x};
  return {report,dir,file,p,plan,x,e,machine:p.machine};
}

const original = stripped("04-bench/exp2-payout/payout.gamma");
const library = stripped("04-bench/exp2-payout/approval.gamma");
const checked = original.replace("epoch: Nat }","epoch: Nat, approved: Amount }")
  .replace(/(      match Approval.verify[^]*?\n      \})\n\n    on Cancel/,(_,body) =>
    "      if a.approved != amount { stay WaitingApproval(w) } else {\n"+
    body.replace(/^/gm,"  ")+"\n      }\n\n    on Cancel");
const bound = checked.replace("a.sig, a.epoch)","a.sig, a.epoch, a.approved)");
const sealed = library.replace("epoch: Nat,","epoch: Nat, approved: Int,")
  .replace("epoch: Nat)","epoch: Nat, approved: Int)").replace("epoch: epoch }","epoch: epoch, approved: approved }");

// Start with a new store for every order, including declined approvals.
// Dispatch the checks in our own order and compare the complete payment.
function payment(machine,amount,approved,embedded) {
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"orders",nowMs:()=>41});
  const req = "r:📒", who = "Jo", epoch = 3, id = "desk";
  try {
    const claim = ()=>s.claimPendingOutbox(id,41,machine.protocol.command);
    const deliver = event=>assert.ok(s.dispatchEvent(machine,id,event).accepted);
    s.createInstance(machine,id,{req,amount});
    const checks = claim();
    assert.equal(checks.length,2);
    for (const kind of ["Checks.run_budget","Checks.run_compliance"]) {
      const c = checks.find(x=>x.kind===kind);
      assert.deepEqual(c.payload,{req,amount});
      deliver({kind:kind+"::Pass",attemptId:c.attemptId,claimGen:c.claimGen});
    }
    deliver({kind:"Approve",payload:{who,epoch,sig:"sig:"+req+":"+who,...(approved!==undefined && {approved})}});
    const calls = claim();
    if (approved!==undefined && approved!==amount) {
      assert.equal(s.getState(id).state.tag,"WaitingApproval");
      assert.deepEqual(calls,[]);
      return;
    }
    assert.equal(calls.length,1);
    assert.equal(calls[0].kind,"Bank.bank_payout");
    const token = {req,approver:who,epoch,...(embedded && {approved})};
    assert.deepEqual(calls[0].payload,{token,key:"payout:"+req,amount});
    return calls[0].payload;
  } finally { s.close(); }
}

test("the unchanged caller input suffices for both amounts in the original payout",async t=>{
  const {machine,report,e} = await sample(t,original,library);
  const row = field(report,"amount");
  assert.equal(row.status,"varies",row.reason);
  assert.equal(row.pair.input,null);
  assert.deepEqual(row.before.answer,row.after.answer);
  assert.match(tokenPairLines(e)[1],/Approve input stayed the same/);
  assert.deepEqual(payment(machine,31),{...payment(machine,19),amount:31});
});

for (const embedded of [false,true]) test(embedded ? "a token that carries the checked value determines the direct amount" :
    "two different accepted caller inputs produce identical tokens and keys on the initial write",async t=>{
  const {report,x,machine,e,dir} = await sample(t,embedded?bound:checked,embedded?sealed:library);
  assert.equal(x.program.enforcements,0);
  const row = field(report,"amount"), direct = x.rows[row.group];
  assert.equal(direct.event,"Approve");
  assert.equal(direct.later,false);
  assert.ok(direct.fields.every(f=>f.status==="determined"));
  assert.equal(row.status,embedded?"determined":"varies",row.reason);
  assert.deepEqual(row.pair,{start:"start.amount",input:"Approve.approved",otherRequests:true,
    onlyField:!embedded,sameRecords:!embedded});
  for (const run of [row.before,row.after]) {
    assert.equal(run.inputs.length,4);
    assert.equal(run.write.attemptId,3);
    assert.equal(run.write.payload.amount,run.answer.payload.approved);
    assert.equal(run.write.payload.amount,run.inputs[0].init.amount);
    assert.equal(run.others.length,2);
    for (const call of run.others) assert.equal(call.payload.amount,run.write.payload.amount);
  }
  const a = row.before.write.payload, b = row.after.write.payload;
  assert.equal(a.key,b.key);
  assert.notEqual(a.amount,b.amount);
  if (embedded) assert.deepEqual(b.token,{...a.token,approved:b.amount});
  else assert.deepEqual(b,{...a,amount:b.amount});

  const text = tokenPairLines(JSON.parse(JSON.stringify(e)));
  assert.equal(text.length,2);
  assert.deepEqual(tokenPairLines(e,{brief:true}),text);
  if (embedded) {
    assert.match(text[0],/same token requires the same amount/);
    const script = readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(script),row.proof.digest);
    assert.ok(script.includes(report.digest));
    assert.deepEqual(row.proof.expected,["sat","unsat"]);
    assert.deepEqual(solve(script),row.proof.expected);
    // Removing the matching-record premise must permit a difference.
    assert.deepEqual(solve(script.replace(/\(= y0_(\d+) y1_\1\)/g,"true")),["sat","sat"]);
  } else {
    assert.match(text[0],/Bank\.bank_payout.*same token and key.*amount/);
    assert.match(text[1],/start\.amount and Approve\.approved.*Other requests/);
  }
  for (const edit of [
    (e,r)=>r.after.write.payload.token.epoch++, (e,r)=>r.before.inputs[0].init.amount++,
    (e,r)=>r.after.write.claimGen++, (e,r)=>r.pair.start="start.other", (e,r)=>r.after.others.pop(),
    (e,r)=>r.status="open", (e,r)=>r.records.pop(), (e,r)=>e.currentExchanges.rows[r.group].event="Other",
    (e,r)=>e.currentExchanges.rows[r.group].example.write.payload.amount++, e=>e.currentInduction.digest="stale",
    e=>e.currentExecutions.status="disagreement", e=>e.currentExchanges.status="unverified",
    ...(embedded ? [(e,r)=>r.proof.expected.pop(), (e,r)=>r.proof.digest="other"] : []),
  ]) {
    const copy = JSON.parse(JSON.stringify(e));
    edit(copy,field(copy.currentExchanges.tokenPairs,"amount"));
    assert.deepEqual(tokenPairLines(copy),[],String(edit));
  }
  const amounts = [11,37,Number.MAX_SAFE_INTEGER], calls = [];
  for (const x of amounts) for (const y of amounts) {
    const call = payment(machine,x,y,embedded);
    if (call) calls.push(call);
  }
  assert.deepEqual(calls.map(c=>c.amount),amounts);
  assert.equal(new Set(calls.map(c=>JSON.stringify([c.token,c.key]))).size,embedded?3:1);
});

test("no retries or caller event, ten packing programs and 640 independent scanner runs",async t=>{
  assert.deepEqual(await matrix(code=>sample(t,code)),{programs:10,histories:640,writes:80,collisions:4,determined:6});
});

// Use the generated public API on independent stores. The same submission
// in one live store conflicts. A recipient that ties its answer to the
// whole order distinguishes both of the edits even across stores.
async function post(entry,writer,payee,currency,bind,permit="same permit",gross=24993) {
  const calls = [], input = {payee,currency,gross};
  const service = entry.open({db:":memory:",writer,verify:assert.fail,externals:{
    Approvals:{check({order}) {
      calls.push(order);
      return {tag:"Granted",value:bind ? JSON.stringify(order) : permit};
    }},
    Bank:{post(body) { calls.push(body); return {tag:"TimedOut"}; },lookup:assert.fail},
    Storage:{write:assert.fail,watch:assert.fail},
  }});
  try {
    const owner = service.for("clinic");
    owner.submit("order-7",input);
    await service.step();
    await service.step();
    assert.throws(()=>owner.submit("order-7",{...input,payee:"other"}),{name:"RequestConflictError"});
    assert.equal(calls.length,2);
    const fee=Math.floor(gross/100);
    assert.deepEqual(calls[0],{operation:JSON.stringify(["clinic","order-7"]),...input,fee,net:gross-fee});
    assert.deepEqual(calls[1].order,calls[0]);
    return calls[1];
  } finally { await service.close(); }
}

for (const name of ["payout","payout-v2"]) test(name+" task, same service key and simulated permit on different orders",async t=>{
  const {file,dir,e,x,report} = await sample(t,stripped("04-bench/exp4-payments/"+name+".gamma"));
  const fields = ["order.currency","order.payee"];
  assert.deepEqual(report.rows.filter(r=>r.status==="varies").map(r=>r.field).sort(),[...fields,"permit"]);
  for (const key of fields) {
    const {group,fixedReply,before:a,after:b,pair} = field(report,key);
    assert.equal(x.rows[group].fields.find(f=>f.name===key).status,"determined");
    assert.equal(fixedReply,"permit");
    assert.equal(pair.input,null);
    assert.equal(pair.onlyField,true);
    assert.equal(a.inputs[0].init.operation,b.inputs[0].init.operation);
    assert.deepEqual(a.answer,b.answer);
    assert.notDeepEqual(a.request.payload,b.request.payload);
    for (const s of [a,b]) assert.deepEqual(s.write.payload,{order:s.request.payload.order,permit:s.answer.payload});
  }
  const permit=field(report,"permit");
  assert.equal(permit.pair.start,null);
  assert.equal(permit.pair.input,"Approvals.check::Granted");
  assert.deepEqual(permit.before.request,permit.after.request);
  assert.deepEqual(permit.before.write.payload.order,permit.after.write.payload.order);
  assert.notEqual(permit.before.write.payload.permit,permit.after.write.payload.permit);
  const gross=field(report,"order.gross");
  assert.equal(gross.status,"determined",gross.reason);
  assert.deepEqual(gross.heldFields,["order.fee","order.net"]);
  assert.equal(gross.pair.start,"start.gross");
  assert.equal(gross.pair.input,null);
  assert.ok(!gross.pair.onlyField);
  const query=readFileSync(join(dir,gross.proof.file),"utf8");
  assert.equal(hash(query),gross.proof.digest);
  assert.deepEqual(solve(query),["sat","unsat"]);
  const dependencies=[...query.matchAll(/\(= y0_(\d+) y1_\1\)/g)];
  assert.equal(dependencies.length,2);
  for (const [term] of dependencies) assert.deepEqual(solve(query.replace(term,"true")),["sat","sat"]);
  const edited=structuredClone(e);
  field(edited.currentExchanges.tokenPairs,"order.gross").heldFields=["order.gross"];
  assert.deepEqual(tokenPairLines(edited),[]);
  const lines = tokenPairLines(e);
  assert.equal(lines.length,6);
  assert.deepEqual(tokenPairLines(e,{brief:true}),lines.slice(0,2));
  assert.match(lines[3],/same start received two different simulated replies/);
  assert.match(lines[4],/matching order.fee and order.net implies matching order.gross/);
  assert.match(lines[0],/fresh stores.*same service key and permit.*order.currency.*order.payee/);
  assert.match(lines[1],/Different Approvals.check requests.*same simulated Granted reply/);
  const {bindings:{gammaEntry:entry}} = await compile(gamma,file);
  const {bindings:{writerProgram:writer}} = await compile(gamma,join(dir,"writer.gamma"));
  const again=await post(entry,writer,"Ada","CHF",false,"second permit");
  const initial=await post(entry,writer,"Ada","CHF",false);
  assert.deepEqual(again,{...initial,permit:"second permit"});
  const all=new Map();
  for (const amount of [1,2,98,99,100,101,199,200,24992,24993,25000,999999999999,1000000000000]) {
    const {order}=await post(entry,writer,"Ada","CHF",false,"same permit",amount);
    const pair=JSON.stringify([order.fee,order.net]);
    assert(!all.has(pair));
    all.set(pair,order.gross);
  }
  for (const bind of [false,true]) {
    const base = await post(entry,writer,"Ada","CHF",bind);
    const other = await post(entry,writer,"Sam","CHF",bind);
    const euro = await post(entry,writer,"Ada","EUR",bind);
    assert.deepEqual(other.order,{...base.order,payee:"Sam"});
    assert.deepEqual(euro.order,{...base.order,currency:"EUR"});
    assert.equal(new Set([base,other,euro].map(c=>c.permit)).size,bind?3:1);
  }
});

test("one bypassing branch defeats the universal check across the whole handler",async t=>{
  const split = warehouse.replace("let label = Label { barcode: s.barcode, listed: 0 }",
    "if boxes > 6 {\n"+
    "          send Warehouse.ship(Label { barcode: s.barcode, listed: 0 }, boxes, order, timeout: 1s)\n"+
    "          enter Shipping\n        } else {\n"+
    "        let label = Label { barcode: s.barcode, listed: s.sheets }")
    .replace("enter Shipping\n      }","enter Shipping\n        }\n      }");
  const {machine,report} = await sample(t,split);
  const row = field(report,"box_count");
  assert.notEqual(row.status,"determined");
  assert.equal(row.proof,undefined);
  assert.deepEqual(ship(machine,8,96),{...ship(machine,7,84),boxCount:8});
  assert.notDeepEqual(ship(machine,1,12).label,ship(machine,2,24).label);
});

test("an unmodeled changing field, one reachable value or a guard blocking the second write leaves the question open",async t=>{
  const optional = warehouse.replace("listed: Nat","listed: Nat, note: Option<Count>")
    .replace("listed: 0","listed: 0, note: Some(s.sheets)");
  const one = warehouse.replace("boxes * 12 !=","boxes != 1 || boxes * 12 !=").replace("listed: 0","listed: s.sheets");
  const guarded = warehouse+"\ncontract { enforce matching on Warehouse.ship(l,n,r) => n == 1 }\n";
  for (const source of [optional,one,guarded]) {
    const {report,e,machine} = await sample(t,source);
    const row = field(report,"box_count");
    assert.equal(row.status,"open");
    assert.equal(row.proof,undefined);
    assert.deepEqual(tokenPairLines(e),[]);
    if (source===optional) assert.notDeepEqual(ship(machine,1,12).label,ship(machine,2,24).label);
    if (source===guarded) assert.ok(report.explored.guarded);
  }
});

test("insufficient or altered evidence cannot certify a pair",async t=>{
  const {p,plan,x} = await sample(t,warehouse);
  assert.equal((await tokenPairs({...plan,digest:"other"},x.rows,p)).status,"unverified");
  const missing = structuredClone(plan);
  delete missing.handlers.find(h=>h.event==="Warehouse.weigh::Read").routes.find(r=>r.sends.length).sends[0].fields["sent.box_count"];
  assert.equal(field(await tokenPairs(missing,x.rows,p),"box_count"),undefined);
  const seed = structuredClone(x.rows);
  seed[0].example.write.claimGen++;
  assert.equal((await tokenPairs(plan,seed,p)).status,"disagreement");
});

for (const layer of ["adapter","store","earlier request"]) test("a changed "+layer+" on the second run invalidates the pair",async t=>{
  const {p,plan,x,report} = await sample(t,warehouse);
  const first = field(report,"box_count").before.inputs[0].init.boxes;
  const proto = SqliteGammaStore.prototype, original = proto.claimPendingOutbox;
  let edits=0;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const calls = original.apply(this,args);
    if (this.getContext(args[0]).boxes!==first) for (const c of calls) {
      if (layer==="earlier request" && c.kind==="Warehouse.weigh") { c.payload.order+="x"; edits++; }
      if (layer!=="earlier request" && c.kind==="Warehouse.ship") {
        edits++;
        if (layer==="adapter") c.payload.boxCount = first;
        else this.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.boxCount',?) WHERE kind='Warehouse.ship'").run(first);
      }
    }
    return calls;
  });
  const r = await tokenPairs(plan,x.rows,p);
  assert.equal(edits,1);
  assert.equal(r.status,"disagreement",r.error);
  assert.match(r.error,/differs from issued command|SQLite queue differs/);
  assert.equal(field(r,"box_count").proof,undefined);
});

test("a constant net breaks the two-field implication and changes only gross",async t=>{
  const source=stripped("04-bench/exp4-payments/payout.gamma").replace("net: gross - charge","net: 1");
  const {report,e}=await sample(t,source);
  const r=field(report,"order.gross");
  assert.equal(r.status,"varies",r.reason);
  assert.equal(r.proof,undefined);
  assert.equal(r.pair.onlyField,true);
  const a=r.before.write.payload,b=r.after.write.payload;
  assert.equal(a.order.net,1);
  assert.notEqual(a.order.gross,b.order.gross);
  assert.deepEqual({...a,order:{...a.order,gross:b.order.gross}},b);
  assert.match(tokenPairLines(e)[0],/order.gross/);
});

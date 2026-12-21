// Exercise all write sites, including sites that share a source line or
// are reached only after a timeout. Separate stores below choose their
// own amounts, clocks, signatures and order of the preliminary checks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { beforeHandoff } from "../../compiler/bin/model/scripted-peer.mjs";
import { tokenWrites, tokenWriteLines } from "../../compiler/bin/model/token-writes.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { stripped } from "./bare.mjs";
import { matrix, warehouse } from "./token-matrix.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000}).trim().split(/\r?\n/);
const get=(r,name)=>r.across.find(a=>a.field===name);

async function sample(t,source,helper) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-token-writes-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  if (helper) writeFileSync(join(dir,"approval.gamma"),helper);
  if (source.includes("./protocol.gamma")) for (const name of ["protocol","writer"])
    writeFileSync(join(dir,name+".gamma"),stripped("04-bench/exp4-payments/"+name+".gamma"));
  const plan=inductionPlan(gamma,file,undefined,{exchange:true});
  const x=await exchanges(gamma,file,plan.digest,dir);
  if (x) assert.equal(x.status,"analyzed",x.error);
  const prior=await program(gamma,file),p=await beforeHandoff(gamma,file,await enforcedProgram(gamma,file,prior));
  const report=x?.tokenWrites;
  assert.equal(report?.status,"analyzed",report?.error);
  assert.equal(report.digest,p.info.digest);
  for (const key of ["replays","decisions","questions"]) assert.ok(report.explored[key]<=report.bounds[key]);
  assert.equal(report.rows.length,1);
  const [row]=report.rows;
  // The independent lowered coverage list counts each commit and every
  // co-issued instruction, including alternate names of the same branch.
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:16<<20}));
  assert.equal(hash(raw.source),report.digest);
  const sites=raw.coverage.flatMap(([from,event,line,,,routes])=>routes.flatMap(([to,entered,exit,sends],route)=>
    sends.flatMap(([op,kind,write],index)=>op===row.operation && kind==="write" ?
      [{from,event,line,to,exit,entered,route,index,write}] : [])));
  assert.deepEqual(row.sites,sites);
  const e={current:{status:"analyzed"},currentInduction:{status:"proved",digest:plan.digest},
    currentExecutions:{status:"sampled",program:p.info},currentExchanges:{...x,status:"analyzed",program:p.info,tokenWrites:report}};
  return {dir,file,plan,p,x,e,row,machine:p.machine,report};
}

function archive({dir,row,report},answer) {
  const {proof}=answer;
  const script=readFileSync(join(dir,proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.ok(script.includes(report.digest));
  assert.deepEqual(proof.expected,["sat","unsat"]);
  assert.deepEqual(solve(script),proof.expected);
  if (answer!==row.history) {
    assert.equal(proof.requires,row.history.proof.digest);
    assert.ok(script.includes(proof.requires));
    if (proof.usesFirst) {
      assert.equal(proof.usesFirst,row.within.proof.digest);
      assert.ok(script.includes(proof.usesFirst));
    }
  }
  return script;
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

const retry=expression=>bound.replace("p.token, amount, p.key","p.token, "+expression+", p.key");

// No synthetic attempts or chosen inputs from the verifier. Use five
// fresh writes on a separately controlled clock. Inspect each durable row.
function pay(machine,amount,checked,embedded) {
  const id="independent", req="desk:🌱", who="Ari", epoch=17;
  let now=31;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"counter",nowMs:()=>now});
  try {
    const claim=()=>db.claimPendingOutbox(id,now,machine.protocol.command);
    const deliver=e=>assert.ok(db.dispatchEvent(machine,id,e).accepted);
    const reply=(c,tag)=>deliver({kind:c.kind+"::"+tag,attemptId:c.attemptId,claimGen:c.claimGen});
    db.createInstance(machine,id,{amount,req});
    const checks=claim();
    assert.equal(checks.length,2);
    for (const name of ["Checks.run_budget","Checks.run_compliance"]) {
      const c=checks.find(x=>x.kind===name);
      assert.deepEqual(c.payload,{req,amount});
      reply(c,"Pass");
    }
    const approval={who,epoch,sig:"sig:"+req+":"+who,...(checked && {approved:amount})};
    deliver({kind:"Approve",payload:approval});
    const token={req,approver:who,epoch,...(embedded && {approved:amount})};
    const payloads=[];
    for (let i=0;i<5;i++) {
      const calls=claim(), [write]=calls;
      assert.equal(calls.length,1);
      assert.deepEqual([write.kind,write.attemptId,write.claimGen,write.timeoutMs,write.readonly],
        ["Bank.bank_payout",3+i*2,1,10000,false]);
      assert.deepEqual(write.payload.token,token);
      const durable=db.db.prepare("SELECT payload_json,status FROM outbox WHERE attempt_id=?").get(write.attemptId);
      assert.equal(durable.status,"Dispatched");
      assert.deepEqual(JSON.parse(durable.payload_json),write.payload);
      payloads.push(write.payload);
      now+=write.timeoutMs;
      reply(write,"TimedOut");
      const [lookup]=claim();
      assert.equal(lookup.kind,"Bank.bank_lookup");
      assert.deepEqual(lookup.payload,{key:"payout:"+req});
      reply(lookup,"NotFound");
      if (i===4) break;
      const [timer]=db.findDueTimers(id,now+5000);
      assert.deepEqual([timer.name,timer.dueAtMs],["RetryNow",now+5000]);
      now+=5009;
      deliver({kind:timer.name,timerId:timer.timerId,payload:{at:timer.dueAtMs}});
    }
    assert.equal(db.getState(id).state.tag,"NeedsReconciliation");
    assert.equal(claim().length,0);
    assert.deepEqual(db.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(c=>c.status),Array(12).fill("Settled"));
    return payloads;
  } finally { db.close(); }
}

for (const [name,source,embedded] of [["original",original,false],["checked",checked,false],["embedded",bound,true]]) {
  test(name+" payout compares matching tokens across launches separately from repeated writes",async t=>{
    const s=await sample(t,source,embedded?sealed:library);
    const {row,machine,e}=s, amount=get(row,"amount");
    assert.deepEqual(row.sites.map(x=>x.event),["Approve","RetryNow"]);
    assert.equal(amount.status,embedded?"determined":"varies");
    assert.equal(row.within.status,"identical");
    assert.equal(row.runs.some(r=>r.writes.length===5),true);
    for (const run of row.runs) {
      assert.ok(run.writes.length>1);
      assert.equal(new Set(run.writes.map(w=>w.call.attemptId)).size,run.writes.length);
      assert.ok(run.writes.every(w=>w.call.claimGen===1 && w.call.safeUntilMs===run.writes[0].call.safeUntilMs &&
        JSON.stringify(w.call.payload)===JSON.stringify(run.writes[0].call.payload)));
    }
    const text=tokenWriteLines(JSON.parse(JSON.stringify(e)));
    assert.match(text.at(-1),/Within each fresh run.*same payload/);
    archive(s,row.history);
    const repeated=archive(s,row.within);
    const epoch=repeated.match(/; (frozen\d+) = earlier\.token\.epoch/)[1];
    const unbound=repeated.replace(new RegExp("\\(= "+epoch+" x1_\\d+\\)","g"),"true");
    assert.deepEqual(solve(unbound),["sat","sat"]);
    if (embedded) {
      assert.deepEqual(amount.held,["token.approved"]);
      assert.match(text[0],/same token requires the same amount/);
      assert.match(text[1],/token.approved/);
      assert.equal(amount.proof.usesFirst,undefined);
      const script=archive(s,amount);
      assert.deepEqual(solve(script.replace(/\(= out0_(\d+) out1_\1\)/g,"true")),["sat","sat"]);
      for (const tag of ["Paying","Reconciling","RetryWait"]) {
        const state=row.history.states.find(h=>h.tag===tag);
        assert.ok(state.facts.some(f=>f.a==="saved.token.approved" && f.b==="start.amount" && f.op==="=="));
      }
    } else {
      assert.equal(amount.proof,undefined);
      assert.equal(amount.pair.equalStart,false);
      assert.deepEqual(amount.pair.changed,["amount"]);
      assert.match(text[0],/same token.*amount/);
      assert.deepEqual(tokenWriteLines(e,{omitDirect:true}),[text.at(-1)]);
    }
    const [a,b]=[19,31].map(n=>pay(machine,n,source!==original,embedded));
    for (const [i,r] of [a,b].entries()) for (const p of r) {
      assert.deepEqual(p,r[0]);
      assert.equal(p.amount,[19,31][i]);
      assert.equal(p.key,"payout:desk:🌱");
    }
    assert.equal(JSON.stringify(a[0].token)===JSON.stringify(b[0].token),!embedded);
  });
}

for (const n of [2,3,5]) test("a change beginning with write "+n+" defeats both implications",async t=>{
  const s=await sample(t,retry("if p.attempts >= "+(n-1)+" { amount + 1 } else { amount }"),sealed);
  const {row,x,e,machine}=s, amount=get(row,"amount");
  assert.equal(x.tokenPairs.rows.find(r=>r.field==="amount").status,"determined");
  assert.equal(amount.status,"varies");
  assert.equal(amount.pair.matching,true);
  assert.equal(amount.pair.equalStart,true);
  assert.notEqual(amount.pair.left[0],amount.pair.right[0]);
  assert.deepEqual(amount.pair.changed,["amount"]);
  assert.equal(row.within.status,"different");
  assert.equal(row.within.pair.left[0],row.within.pair.right[0]);
  assert.equal(row.within.pair.right[1],n-1);
  assert.equal(amount.proof,undefined);
  assert.equal(row.within.proof,undefined);
  const writes=pay(machine,63,true,true);
  assert.deepEqual(writes.map(w=>w.amount),Array.from({length:5},(_,i)=>i<n-1?63:64));
  assert.ok(writes.every(w=>w.key===writes[0].key));
  assert.match(tokenWriteLines(e).at(-1),new RegExp("writes 1 and "+n+" differed in amount"));
  assert.deepEqual(tokenWriteLines(e,{omitDirect:true}),tokenWriteLines(e));
});

test("an altered key can leave the amount implication true but break whole payload equality",async t=>{
  const source=bound.replace("p.token, amount, p.key",'p.token, amount, "alternate"');
  const s=await sample(t,source,sealed);
  const {row,machine}=s;
  assert.equal(get(row,"amount").status,"determined");
  assert.equal(get(row,"key").status,"varies");
  assert.equal(row.within.status,"different");
  assert.deepEqual(row.within.pair.changed,["key"]);
  const writes=pay(machine,7,true,true);
  assert.deepEqual(writes.map(x=>x.key),["payout:desk:🌱",...Array(4).fill("alternate")]);
  assert.ok(writes.every(x=>x.amount===7));
});

test("the payload comparison excludes dispatch timing and attempt identities",async t=>{
  const source=bound.replace("p.token, amount, p.key, timeout: 10s","p.token, amount, p.key, timeout: 9s");
  const {row}=await sample(t,source,sealed);
  const [first,repeat]=row.runs[0].writes;
  assert.equal(row.within.status,"identical");
  assert.deepEqual(first.call.payload,repeat.call.payload);
  assert.notEqual(first.call.timeoutMs,repeat.call.timeoutMs);
  assert.notEqual(first.call.attemptId,repeat.call.attemptId);
});

const rare=retry("if amount == 8765 { amount + 1 } else { amount }");
test("a model suggests an exceptional amount absent from both direct examples",async t=>{
  const {row,e,machine,x}=await sample(t,rare,sealed);
  const first=x.tokenPairs.rows.find(a=>a.field==="amount");
  assert.equal(first.status,"determined");
  assert.ok([first.before,first.after].every(r=>r.inputs[0].init.amount!==8765));
  const changed=row.runs.find(r=>r.changedLaunch==="start.amount");
  assert.equal(changed.inputs[0].init.amount,8765);
  assert.equal(changed.inputs.find(i=>i.event?.kind==="Approve").event.payload.approved,8765);
  assert.deepEqual(changed.writes.slice(0,2).map(w=>w.call.payload.amount),[8765,8766]);
  assert.equal(row.within.status,"different");
  assert.equal(get(row,"amount").status,"varies");
  assert.match(tokenWriteLines(e,{omitDirect:true})[0],/8765/);
  const short=tokenWriteLines(e,{brief:true,changesOnly:true});
  assert.equal(short.length,1);
  assert.match(short[0],/writes 1 and 2 differed in amount \(8765 → 8766\)/);
  assert.equal(tokenWriteLines(e,{brief:true,acrossOnly:true}).length,2);
  assert.deepEqual(pay(machine,8765,true,true).map(x=>x.amount),[8765,8766,8766,8766,8766]);
});

test("a model is inconclusive if the chosen caller inputs cannot reproduce it",async t=>{
  const source=rare.replace("amount == 8765",'amount == 8765 && req == "desk:🌱"');
  const {row,e,machine}=await sample(t,source,sealed);
  assert.equal(row.within.status,"open");
  assert.equal(get(row,"amount").status,"open");
  assert.deepEqual(tokenWriteLines(e),[]);
  assert.deepEqual(pay(machine,8765,true,true).map(x=>x.amount),[8765,8766,8766,8766,8766]);
});

test("an enforcement can block the proposed exceptional payment",async t=>{
  const code=rare+"\ncontract { enforce cap on Bank.bank_payout(t,n,k) => n < 8765 }\n";
  const {row,e,machine,report}=await sample(t,code,sealed);
  assert.ok(report.explored.guarded>0);
  assert.equal(row.within.status,"open");
  assert.equal(get(row,"amount").status,"open");
  assert.deepEqual(tokenWriteLines(e),[]);
  assert.throws(()=>pay(machine,8765,true,true),{name:"ContractError"});
});

function withRetry(code, next="boxes") {
  return code.replace("Counting Shipping terminal","Counting Shipping(Label) terminal")
    .replace("enter Shipping","enter Shipping(label)")
    .replace("state Shipping {","state Shipping(label) {")
    .replace("on Warehouse.ship::{Sent | TimedOut | UncertainCrash} => enter End",
      "on Warehouse.ship::Sent => enter End\n"+
      "    on Warehouse.ship::{TimedOut | UncertainCrash} => {\n"+
      "      send Warehouse.ship(label, "+next+", order, timeout: 1s)\n"+
      "      enter Shipping(label)\n"+
      "    }");
}

for (const repeated of [false,true]) test("ten scanner versions "+(repeated?"with":"without")+" a retry loop",async t=>{
  const result=await matrix(async source=>{
    const s=await sample(t,repeated?withRetry(source):source);
    const {row,machine,x}=s;
    const count=get(row,"box_count"), direct=x.tokenPairs.rows.find(r=>r.field==="box_count");
    assert.equal(count.status,direct.status);
    if (repeated) {
      assert.equal(row.within.status,"identical");
      assert.ok(row.runs.every(r=>r.writes.length>=3));
      assert.equal(row.history.states.find(h=>h.tag==="before:Shipping").excluded,true);
      archive(s,row.within);
      if (count.status==="determined") {
        assert.deepEqual(count.held,["label.listed"]);
        assert.equal(count.proof.usesFirst,row.within.proof.digest);
      }
    }
    if (count.status==="determined") {
      const script=archive(s,count);
      if (repeated) assert.deepEqual(solve(script.replace(/^\(assert \(or first[01]_.*$/gm,"")),["sat","sat"]);
    }
    return {machine,report:x.tokenPairs};
  });
  assert.deepEqual(result,{programs:10,histories:640,writes:80,collisions:4,determined:6});
});

test("two orders on the same transition are compared in order",async t=>{
  const s=await sample(t,warehouse.replace("listed: 0","listed: s.sheets")
    .replace("enter Shipping","send Warehouse.ship(label, boxes + 1, order, timeout: 1s) enter Shipping"));
  const {row}=s;
  assert.deepEqual(row.sites.map(x=>x.index),[0,1]);
  assert.equal(row.within.status,"different");
  const [first,second]=row.runs[0].writes;
  assert.equal(first.step,second.step);
  assert.equal(second.call.payload.boxCount,first.call.payload.boxCount+1);
  assert.equal(get(row,"box_count").status,"varies");
});

test("an unprojected optional field and a guard-blocked pair cannot yield a proof",async t=>{
  const optional=warehouse.replace("listed: Nat","listed: Nat, note: Option<Count>")
    .replace("listed: 0","listed: 0, note: Some(s.sheets)");
  const dir=mkdtempSync(join(tmpdir(),"gamma-write-option-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,optional);
  const plan=inductionPlan(gamma,file,undefined,{exchange:true});
  const p=await enforcedProgram(gamma,file,await program(gamma,file));
  const blocked=await tokenWrites(gamma,plan,undefined,p);
  assert.equal(blocked.status,"unverified");
  assert.match(blocked.gaps.join(" "),/incomplete payload/);
  const guarded=warehouse+"\ncontract { enforce only_one on Warehouse.ship(l,n,r) => n == 1 }\n";
  const {row,e}=await sample(t,guarded);
  assert.equal(get(row,"box_count"),undefined);
  assert.deepEqual(tokenWriteLines(e),[]);
});

const archiveSource=`module Archive
version 1
type Ticket { mark: Int, who: String }
external Journal {
  send write(ticket: Ticket, copies: Int, timeout: Duration) -> Done | TimedOut | UncertainCrash
}
states v1 { Waiting(Ticket) terminal Closed }
machine Archive(copies: Int, who: String) uses Journal {
  init() => {
    let label = Ticket { mark: copies, who: who }
    send Journal.write(label, copies, timeout: 2s)
    enter Waiting(label)
  }
  state Waiting(t) {
    on Journal.write::Done => enter Closed
    on Journal.write::{TimedOut | UncertainCrash} => {
      send Journal.write(t, copies, timeout: 2s)
      enter Waiting(t)
    }
  }
}`;

test("an initial write requires neither an exchange row nor a caller event",async t=>{
  for (const changed of [false,true]) {
    const code=changed?archiveSource.replace("write(t, copies","write(t, copies + 1"):archiveSource;
    const {row,x}=await sample(t,code);
    assert.deepEqual(x.rows,[]);
    assert.equal(row.sites[0].from,null);
    assert.equal(row.runs[0].writes[0].step,0);
    assert.equal(get(row,"copies").status,changed?"varies":"determined");
    assert.equal(row.within.status,changed?"different":"identical");
  }
});

for (const version of ["payout","payout-v2"]) test(version+" task before local handoff",async t=>{
  const {row}=await sample(t,stripped("04-bench/exp4-payments/"+version+".gamma"));
  const permit=get(row,"permit");
  assert.equal(permit.status,"varies");
  assert.equal(permit.pair.equalStart,true);
  assert.equal(permit.pair.matching,true);
  assert.deepEqual(permit.pair.changed,["permit"]);
  assert.equal(row.within,undefined);
});

test("changed evidence, a missing retry site or a stale build cannot support a line",async t=>{
  const s=await sample(t,bound,sealed);
  for (const mutate of [
    (e,r)=>r.sites.pop(), (e,r)=>r.runs[0].writes[2].call.payload.amount++,
    (e,r)=>r.runs[0].writes[2].call.claimGen++, (e,r)=>r.history.states.pop(),
    (e,r)=>r.history.proof.digest="other", (e,r)=>r.within.proof.expected.pop(),
    (e,r)=>get(r,"amount").held=["amount"], (e,r)=>get(r,"amount").pair.matching=true,
    e=>e.currentInduction.digest="old", e=>e.currentExecutions.status="disagreement",
    e=>e.currentExchanges.status="unverified", e=>e.currentExchanges.program.digest="other",
  ]) {
    const e=structuredClone(s.e);
    mutate(e,e.currentExchanges.tokenWrites.rows[0]);
    assert.deepEqual(tokenWriteLines(e),[],String(mutate));
  }
  const plan=structuredClone(s.plan);
  plan.handlers.find(h=>h.event==="RetryNow").routes.find(r=>r.sends.length).sends.pop();
  assert.equal((await tokenWrites(gamma,plan,s.x,s.p)).status,"unverified");
  assert.equal((await tokenWrites(gamma,{...s.plan,digest:"other"},s.x,s.p)).status,"unverified");
  const x=structuredClone(s.x);
  x.tokenPairs.rows[0].before.write.payload.amount++;
  assert.equal((await tokenWrites(gamma,s.plan,x,s.p)).status,"disagreement");
});

test("adapter and store controls on a later write and intervening lookup",async t=>{
  const s=await sample(t,bound,sealed);
  for (const which of ["adapter","outbox","lookup"]) {
    const proto=SqliteGammaStore.prototype, original=proto.claimPendingOutbox;
    let edits=0;
    const mock=t.mock.method(proto,"claimPendingOutbox",function(...args){
      const calls=original.apply(this,args);
      for (const c of calls) {
        if (which==="lookup" && c.attemptId===6) { c.payload.key+="!"; edits++; }
        if (which!=="lookup" && c.attemptId===7) {
          if (which==="adapter") c.payload.amount++;
          else this.db.prepare("UPDATE outbox SET payload_json=json_set(payload_json,'$.amount',123) WHERE attempt_id=7").run();
          edits++;
        }
      }
      return calls;
    });
    const r=await tokenWrites(gamma,s.plan,s.x,s.p);
    mock.mock.restore();
    assert.equal(edits,1);
    assert.equal(r.status,"disagreement",r.error);
    assert.match(r.error,/SQLite queue differs|differs from issued command/);
    assert.deepEqual(r.rows,[]);
  }
});

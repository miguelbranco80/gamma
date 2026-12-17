// Compare amounts within one instance, without a previous source, policy,
// examples or field mapping. The expected amounts below never enter review.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { requestComparisons, requestComparisonLines } from "../../compiler/bin/model/request-comparisons.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payment = file=>stripped("04-bench/exp4-payments/"+file+".gamma");
const payout = payment("payout"), call = "payment(operation, payee, currency, gross), permit";
const changed = payout.replace(call,"payment(operation, payee, currency, gross) with { fee: (gross + 1) / 100, net: gross - (gross + 1) / 100 }, permit");

function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-compare-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  if (source.includes("./protocol.gamma")) for (const name of ["protocol","writer"])
    writeFileSync(join(dir,name+".gamma"),payment(name));
  return {dir,file};
}

const solve = input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000}).trim().split(/\r?\n/);

// Independent SQLite path. Use our own keys, clock, answers and arithmetic.
// Exercise a complete block of cents, the next boundary and the declared cap.
async function payments(file,dir,edited) {
  const {bindings:{payoutMachine:m}} = await compile(gamma,file);
  const {bindings:{writerMachine:w}} = await compile(gamma,join(dir,"writer.gamma"));
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>29});
  try {
    s.linkWriter(m,w,assert.fail);
    const numbers = [...Array.from({length:100},(_,i)=>i+1),198,199,200,999999999999,1000000000000];
    for (const gross of numbers) {
      const operation = "inv-"+gross, input = {operation,gross,payee:"Moon",currency:"CHF"};
      const fee = Number(BigInt(gross)/100n), net = gross-fee;
      const delta = edited && gross%100===99 ? 1 : 0;
      const claim = ()=>s.claimPendingOutbox(operation,29,m.protocol.command);
      s.createInstance(m,operation,input);
      const [a] = claim();
      assert.equal(a.kind,"Approvals.check");
      assert.deepEqual(a.payload.order,{...input,fee,net});
      assert.ok(s.dispatchEvent(m,operation,{kind:"Approvals.check::Granted",payload:"yes",
        attemptId:a.attemptId,claimGen:a.claimGen}).accepted);
      const [b] = claim();
      assert.equal(b.kind,"Bank.post");
      assert.deepEqual(b.payload,{order:{...input,fee:fee+delta,net:net-delta},permit:"yes"});
      const saved = s.db.prepare("SELECT status,payload_json FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(operation);
      assert.deepEqual(saved.map(row=>row.status),["Settled","Dispatched"]);
      assert.deepEqual(saved.map(row=>JSON.parse(row.payload_json)),[a.payload,b.payload]);
    }
  } finally { s.close(); }
}

test("one-file payment review isolates one remainder and certifies both differences over every issue",async t=>{
  assert.notEqual(changed,payout);
  const {dir,file} = fixture(t,changed);
  const result = invoke(dir,gamma,["review","main.gamma","--out","out"]);
  assert.equal(result.status,0,result.stderr);
  const {evidence:e,status} = JSON.parse(readFileSync(join(dir,"out/report.json")));
  assert.equal(status,"analyzed");
  const r = e.currentExchanges.requestComparisons;
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.explored.replays,3);
  assert.deepEqual(r.rows.map(s=>s.request.field),["sent.order.fee","sent.order.net"]);
  for (const [i,row] of r.rows.entries()) {
    assert.equal(row.status,"proved",row.reason);
    assert.deepEqual(row.rule,{delta:i===0?1:-1,divisor:100,remainder:99});
    assert.deepEqual(row.examples.map(s=>[s.x,s.before,s.after]),i===0 ?
      [[99,0,1],[199,1,2],[100,1,1]] : [[99,99,98],[199,198,197],[100,99,99]]);
    const script = readFileSync(join(dir,"out/current",row.proof.file),"utf8");
    assert.ok(script.includes(r.digest));
    assert.equal(hash(script),row.proof.digest);
    assert.deepEqual(row.proof.expected,["sat","sat","sat","unsat"]);
    assert.deepEqual(solve(script),row.proof.expected);
    // Preserve every example query, changing only the universal claim.
    const wrong = script.replace("(mod x2_0 100) 99","(mod x2_0 100) 98");
    assert.deepEqual(solve(wrong),["sat","sat","sat","sat"]);
  }
  const lines = requestComparisonLines(e);
  assert.equal(lines.length,4);
  assert.match(lines[0],/start\.gross = 99 · Approvals\.check\.order\.fee = 0, then Bank\.post\.order\.fee = 1/);
  assert.match(lines[1],/1 higher when start\.gross mod 100 = 99/);
  assert.match(lines[3],/1 lower when start\.gross mod 100 = 99/);
  assert.deepEqual(requestComparisonLines(e,{brief:true}),lines.slice(0,2));
  for (const line of lines) assert.ok(result.stdout.includes(line));
  const actual = JSON.parse(readFileSync(join(dir,"out/report.json")));
  assert.deepEqual(brief(actual).split("\n").slice(1,3),lines.slice(0,2).map(s=>"  "+s));
  for (const edit of [
    c=>c.currentInduction.digest="other", c=>c.currentExecutions.status="disagreement",
    c=>c.currentExchanges.status="unverified", (_,row)=>row.rule.divisor=99,
    (_,row)=>row.proof.expected.pop(), (_,row)=>row.examples[0].run.write.payload.order.fee++,
    (_,row)=>row.examples[1].run.request.claimGen++, (_,row)=>row.request.lines.pop(),
  ]) {
    const copy = structuredClone(e);
    edit(copy,copy.currentExchanges.requestComparisons.rows[0]);
    assert.deepEqual(requestComparisonLines(copy),[],String(edit));
  }
  await payments(file,dir,true);
});

test("unchanged payment computations agree, one exceptional gross changes both gross and net",async t=>{
  const {file,dir} = fixture(t,payout);
  const good = await exchanges(gamma,file);
  assert.deepEqual(good.requestComparisons.rows.map(r=>r.rule),[{delta:0},{delta:0}]);
  await payments(file,dir,false);
  const rare = payout.replace(call,"payment(operation, payee, currency, if gross == 73125 { gross - 1 } else { gross }), permit");
  const r = await exchanges(gamma,fixture(t,rare).file);
  assert.deepEqual(r.requestComparisons.rows.map(s=>[s.write.field,s.rule]),[
    ["sent.order.fee",{delta:0}],["sent.order.gross",{delta:-1,at:73125}],["sent.order.net",{delta:-1,at:73125}]]);
});

const press = `module Press
version 1

type Count = Int where self > 0 && self <= 1000000
external Desk {
  send readonly estimate(cases: Int, timeout: Duration) -> Ready | TimedOut
  send ship(box_count: Int, timeout: Duration) -> Sent | TimedOut | UncertainCrash
}
states v1 { Rating Packing terminal Finished }
machine Press(print_run: Count) uses Desk {
  init() => { send Desk.estimate(print_run + print_run / 137,timeout: 1s) enter Rating }
  state Rating {
    on Desk.estimate::Ready => {
      send Desk.ship(print_run + (print_run + 1) / 137,timeout: 1s)
      enter Packing
    }
    on Desk.estimate::TimedOut => enter Finished
  }
  state Packing {
    on Desk.ship::TimedOut => {
      send Desk.ship(print_run + (print_run + 1) / 137,timeout: 1s)
      enter Packing
    }
    on Desk.ship::{Sent | UncertainCrash} => enter Finished
  }
}`;
const estimate = "print_run + print_run / 137", ship = "print_run + (print_run + 1) / 137";

// Independent claim and retry, with a real timeout and a third attempt.
function packing(machine,printRun) {
  let now = 17;
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"press",nowMs:()=>now});
  try {
    s.createInstance(machine,"job",{printRun});
    const claim = ()=>s.claimPendingOutbox("job",now,machine.protocol.command);
    const reply = ({attemptId,claimGen,kind},tag)=>assert.ok(s.dispatchEvent(machine,"job",{kind:kind+"::"+tag,attemptId,claimGen}).accepted);
    const [a] = claim();
    reply(a,"Ready");
    const [b] = claim();
    now += 1000;
    reply(b,"TimedOut");
    const [c] = claim();
    assert.deepEqual([a.kind,b.kind,c.kind],["Desk.estimate","Desk.ship","Desk.ship"]);
    assert.deepEqual([a.attemptId,b.attemptId,c.attemptId],[1,2,3]);
    return [a.payload.cases,b.payload.boxCount,c.payload.boxCount];
  } finally { s.close(); }
}

test("a matching replay with unrelated names still reveals a separating input, including on a retry",async t=>{
  const {file} = fixture(t,press);
  const result = await exchanges(gamma,file);
  const [row] = result.requestComparisons.rows;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual(row.rule,{delta:1,divisor:137,remainder:136});
  assert.equal(row.write.lines.length,2);
  const p = await enforcedProgram(gamma,file);
  const plan = inductionPlan(gamma,file,p.info.digest,{exchange:true});
  // Give the check just one real matching exchange. No prior differing
  // amounts, proposed modulus or sampled input from a second release.
  const matching = row.examples.find(e=>e.before===e.after).run;
  const only = [{...result.rows[0],example:matching,pairs:[]}];
  const again = await requestComparisons(plan,only,p);
  assert.deepEqual(again.rows[0].rule,row.rule);
  assert.deepEqual(again.rows[0].examples.map(e=>[e.x,e.before,e.after]),[[136,136,137],[273,274,275],[137,138,138]]);
  for (const n of [1,135,136,137,138,273,274,1000000]) {
    const before = n+Math.floor(n/137), after = before+Number(n%137===136);
    assert.deepEqual(packing(p.machine,n),[before,after,after]);
  }
  for (const change of [
    s=>delete s.fields["sent.box_count"], s=>s.shape["sent.box_count"]="String", s=>s.operation+=".other",
  ]) {
    const copy = structuredClone(plan);
    change(copy.handlers.find(h=>h.event==="Desk.ship::TimedOut").routes[0].sends[0]);
    assert.equal(await requestComparisons(copy,only,p),undefined,String(change));
  }
});

test("one fixed shift on each send, but a changed retry, hidden exception or blocked answer cannot support the old rule",async t=>{
  const shifted = press.replaceAll(ship,estimate+" + 2");
  const fixed = await exchanges(gamma,fixture(t,shifted).file);
  assert.deepEqual(fixed.requestComparisons.rows[0].rule,{delta:2});
  const retry = press.replace("on Desk.ship::TimedOut => {\n      send Desk.ship("+ship,
    "on Desk.ship::TimedOut => {\n      send Desk.ship("+estimate);
  const hidden = press.replaceAll(ship,"if print_run == 73519 { print_run } else { "+ship+" }");
  const guarded = press+"\ncontract { enforce matching on Desk.ship(n) => n == "+estimate+" }\n";
  for (const code of [retry,hidden,guarded]) {
    const {file} = fixture(t,code);
    const r = (await exchanges(gamma,file)).requestComparisons;
    assert.equal(r.rows[0].status,"open");
    assert.equal(r.rows[0].proof,undefined);
    if (code===guarded) assert.ok(r.explored.guarded>0);
    else {
      const m = (await compile(gamma,file)).bindings.pressMachine;
      assert.deepEqual(code===retry ? packing(m,136) : packing(m,73519),
        code===retry ? [136,137,136] : [73519+Math.floor(73519/137),73519,73519]);
    }
  }
  const ambiguous = press.replace("cases: Int","cases: Int, labels: Int").replace("Desk.estimate("+estimate,"Desk.estimate(print_run,"+estimate);
  assert.equal((await exchanges(gamma,fixture(t,ambiguous).file)).requestComparisons,undefined);
});

test("signed truncation changes the exceptional inputs, but a single negative exception is exact",async t=>{
  const signed = press.replace("self > 0","self >= -1000000");
  const one = signed.replaceAll(ship,"if print_run == -137 { "+estimate+" + 2 } else { "+estimate+" }");
  const {file} = fixture(t,signed);
  assert.equal((await exchanges(gamma,file)).requestComparisons.rows[0].status,"open");
  const m = (await compile(gamma,file)).bindings.pressMachine;
  assert.deepEqual(packing(m,-137),[-138,-137,-137]);
  assert.deepEqual(packing(m,-1),[-1,-1,-1]);
  assert.deepEqual(packing(m,136),[136,137,137]);
  const negative = fixture(t,one);
  const [row] = (await exchanges(gamma,negative.file)).requestComparisons.rows;
  assert.deepEqual(row.rule,{delta:2,at:-137});
  assert.deepEqual(packing((await compile(gamma,negative.file)).bindings.pressMachine,-137),[-138,-136,-136]);
});

test("include duplicate sends, and cap the number of questions instead of dropping sites",async t=>{
  const extra = press.replace("send Desk.ship("+ship+",timeout: 1s)","$&\n      send Desk.ship("+estimate+",timeout: 1s)");
  const [row] = (await exchanges(gamma,fixture(t,extra).file)).requestComparisons.rows;
  assert.equal(row.write.lines.length,3);
  assert.equal(row.status,"open");
  const names = ["a","b","c","d","e"];
  const increments = names.map(x=>x+" + 1").join(",");
  const wide = press.replace("print_run: Count",names.map(x=>x+": Count").join(","))
    .replace("cases: Int",names.map(x=>"first_"+x+": Int").join(","))
    .replace("box_count: Int",names.map(x=>"second_"+x+": Int").join(","))
    .replace(estimate,increments).replaceAll(ship,increments);
  const r = (await exchanges(gamma,fixture(t,wide).file)).requestComparisons;
  assert.equal(r.rows.length,4);
  assert.ok(r.rows.every(s=>s.status==="proved" && s.rule.delta===0 && s.write.lines.length===2));
  assert.deepEqual(r.gaps,["request pairs"]);
  assert.ok(r.explored.replays<=r.bounds.replays && r.explored.decisions<=r.bounds.decisions);
});

for (const layer of ["adapter","store"]) test("a changed "+layer+" at the separating amount invalidates the claim",async t=>{
  const {file} = fixture(t,press);
  const seed = await exchanges(gamma,file);
  const p = await enforcedProgram(gamma,file);
  const plan = inductionPlan(gamma,file,p.info.digest,{exchange:true});
  const proto = SqliteGammaStore.prototype, original = proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const claims = original.apply(this,args);
    for (const c of claims) if (c.kind==="Desk.ship" && c.payload.boxCount===137) {
      if (layer==="adapter") c.payload.boxCount--;
      else this.db.exec("UPDATE outbox SET payload_json=json_set(payload_json,'$.boxCount',136) WHERE kind='Desk.ship'");
    }
    return claims;
  });
  const r = await requestComparisons(plan,seed.rows,p);
  assert.equal(r.status,"disagreement",r.error);
  assert.equal(r.rows[0].proof,undefined);
  assert.match(r.error,/Different saved or dispatched exchange request/);
});

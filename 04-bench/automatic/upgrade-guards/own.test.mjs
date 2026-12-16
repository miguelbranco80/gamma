import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { ContractError, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { guardsAtSource } from "../../../compiler/bin/model/guard-at-source.mjs";
import { guardLines } from "../../../compiler/bin/model/guard-at-source-text.mjs";
import { hash } from "../../../compiler/bin/model/load.mjs";
import { program } from "../../../compiler/bin/model/upgrade-store.mjs";
import { stripped,invoke } from "../bare.mjs";

const root=resolve(import.meta.dirname,"../../.."), bin=join(root,"compiler/bin/gamma");
const intro=stripped("04-bench/exp2-payout/intro/payout.gamma");
const guard=(check,program=intro)=>program+"\ncontract { enforce amount on Bank.pay(dest, n) => "+check+" }\n";

function folder(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-own-guards-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

async function inspect(t,src,extra={}) {
  const dir=folder(t),file=join(dir,"app.gamma");
  for (const [name,text] of Object.entries(extra)) writeFileSync(join(dir,name),text);
  writeFileSync(file,src);
  const p=await program(bin,file), info={digest:p.info.digest,ignoredEnforcements:p.info.enforcements};
  const result=await guardsAtSource(bin,file,info,dir);
  if (info.ignoredEnforcements) assert.equal(result.status,"analyzed",result.error);
  return {dir,file,p,info,result,row:result?.checks[0]};
}

test("an obligatory send cannot satisfy the executable rule, even on fresh inputs other than the sample",async t=>{
  const {dir,file,info,result,row}=await inspect(t,guard("n != cents"));
  assert.equal(row.status,"none");
  assert.equal(result.blockedStart,"Bank.pay");
  assert.equal(result.examples.length,1);
  assert.equal(result.examples[0].blocked.name,"amount");
  const path=join(dir,row.proof.file);
  assert.equal(row.proof.digest,hash(readFileSync(path)));
  assert.deepEqual(row.proof.expected,["sat","unsat","sat"]);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),row.proof.expected);
  const actual=invoke(dir,bin,["review","app.gamma","--brief"]);
  assert.equal(actual.status,1,actual.stdout);
  assert.match(actual.stdout,/^FAILED.*\n.*Cannot start.*Bank.pay/);
  assert.match(actual.stdout,/SQLite refused.*amount.*No state or request was saved/);
  const changed=await guardsAtSource(bin,file,{...info,digest:"different"});
  assert.equal(changed.status,"unverified");
  assert.match(changed.error,/Build changed/);
  assert.equal(changed.blockedStart,undefined);
});

test("conditional send, partial guard, and empty typed domain cannot give a universal startup failure",async t=>{
  const alternative=intro.replace(/send Bank.pay.*\s+enter Paying/,m=>"if cents > 1 { "+m+" } else { enter NeedsReview }");
  assert.notEqual(alternative,intro);
  const {result:r,row}=await inspect(t,guard("n != cents",alternative));
  assert.equal(row.status,"none");
  assert.ok(r.examples.some(x=>x.blocked));
  assert.ok(r.examples.some(x=>x.state==="NeedsReview"));
  assert.equal(r.blockedStart,undefined);
  assert.doesNotMatch(guardLines(r,true).join("\n"),/Cannot start/);
  const partial=await inspect(t,guard("n == 73211"));
  assert.equal(partial.row.status,"open");
  assert.equal(partial.result.blockedStart,undefined);
  const empty=await inspect(t,guard("n != cents",intro.replace("pay(id, cents,","pay(id, cents - cents,")));
  assert.equal(empty.row.status,"open");
  assert.deepEqual(empty.row.proof.expected,["unsat","unsat","unsat"]);
  assert.equal(empty.result.blockedStart,undefined);
});

test("reply guards require an earlier admitted request and do not prove a launch impossible",async t=>{
  const request=guard("n == cents");
  const answer=text=>request.replace("n == cents }","n == cents\n  enforce accepted on Bank.pay::Posted(dest, n, result) => "+text+"\n}");
  const rows=(await inspect(t,answer("result == id"))).result;
  assert.deepEqual(rows.checks.map(x=>[x.reply,x.status]),[[null,"all"],["Posted","open"]]);
  const impossible=(await inspect(t,answer("dest != id"))).result;
  assert.equal(impossible.checks[1].status,"none");
  assert.equal(impossible.blockedStart,undefined);
  assert.match(guardLines(impossible,true).join("\n"),/Bank.pay::Posted.*no typed reply/);
  const refused=(await inspect(t,answer("dest != id").replace("n == cents","n != cents"))).result;
  assert.equal(refused.checks[1].status,"open");
  assert.deepEqual(refused.checks[1].proof.expected,["unsat","unsat","unsat"]);
  assert.equal((await inspect(t,intro)).result,undefined);
});

test("every guarded send of the full payout, including retries, agrees with its rule",async()=>{
  const file=join(root,"04-bench/exp2-payout/payout.gamma"), p=await program(bin,file);
  const r=await guardsAtSource(bin,file,{digest:p.info.digest,ignoredEnforcements:p.info.enforcements});
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.checks.length,6);
  for (const x of r.checks) {
    assert.equal(x.status,"all",x.operation);
    assert.deepEqual(x.proof.expected,["sat","sat","unsat"]);
  }
  const payment=r.checks.find(x=>x.operation==="Bank.bank_payout");
  assert.ok(payment.lines.length>1);
  assert.ok(payment.fields.some(f=>f.field==="token.req"));
});

test("the queued Writer needs an inductive correspondence between assigned items and saved head",async t=>{
  const read=name=>readFileSync(join(root,"04-bench/exp4-payments",name+".gamma"),"utf8");
  const writer=read("writer"), check=text=>inspect(t,text,{"protocol.gamma":read("protocol")});
  const {result:r}=await check(writer);
  assert.equal(r.tried,0);
  assert.equal(r.checks.length,2);
  for (const x of r.checks) {
    assert.equal(x.status,"all",x.reason);
    assert.deepEqual(x.proof.expected,["sat","unsat","sat","sat","unsat"]);
    assert.ok(x.assigned.advances>0);
  }
  const wrong=await check(writer.replace("head: next, tail: None","head: s.head, tail: None"));
  assert.ok(wrong.result.checks.some(x=>x.status==="open"));
  assert.equal(wrong.result.blockedStart,undefined);
});

function table(bits,arg) {
  const terms=[];
  for (let i=0;i<4;i++) if ((bits>>i)&1)
    terms.push("("+((i&2)?"selected":"!selected")+" && "+((i&1)?"sent":"!sent")+")");
  return `module Choice
version 1

external Switch {
  send set(value: Bool, timeout: Duration)
    -> Stored | TimedOut | UncertainCrash
}
states v1 { Sending terminal Done }
machine Choice(selected: Bool) uses Switch {
  init() => { send Switch.set(${arg}, timeout: 1s) enter Sending }
  state Sending {
    on Switch.set::{Stored | TimedOut | UncertainCrash} => enter Done
  }
}
contract { enforce switch_value on Switch.set(sent) => ${terms.join(" || ")||"false"} }
`;
}

test("all 16 predicates on two Boolean inputs agree with independent SQLite starts for both copy and constant sends",async t=>{
  const totals={all:0,none:0,open:0};
  for (const arg of ["selected","false"]) for (let bits=0;bits<16;bits++) {
    const {row,result,file,p}=await inspect(t,table(bits,arg));
    const build=await program(bin,file,p);
    let passes=0;
    for (const selected of [false,true]) {
      const db=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>27182});
      const index=(selected?2:0)+Number(arg==="selected" && selected);
      const allowed=!!(bits&(1<<index));
      try {
        const start=()=>db.createInstance(build.machine,"run",{selected});
        if (allowed) { start(); passes++; }
        else assert.throws(start,ContractError);
        assert.equal(db.db.prepare("SELECT count(*) AS n FROM envelopes").get().n,Number(allowed));
        assert.equal(db.db.prepare("SELECT count(*) AS n FROM outbox").get().n,Number(allowed));
      } finally { db.close(); }
    }
    const expected=["none","open","all"][passes];
    assert.equal(row.status,expected,JSON.stringify({bits,arg,row}));
    assert.equal(!!result.blockedStart,passes===0);
    totals[expected]++;
  }
  assert.deepEqual(totals,{all:8,none:8,open:16});
});

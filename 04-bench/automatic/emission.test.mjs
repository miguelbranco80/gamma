// A bank request for gross can be identical while its statement changes.
// Compare the projected net with a reopened store, then change the printer
// in a disposable compiler and require the production build to stop.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {gamma} from "./choice-cases.mjs";

const source=`module Transfer
version 1

type Money = Int where self > 0 && self <= 1000000
type ResultPair { proof: String, receipt: String, net: Int }
type Outcome = Paid(ResultPair) | Cancelled
fn fee(cents: Int) -> Int { cents / 100 }

external Bank {
  send readonly approve(id: String, timeout: Duration) -> Approved(String) | TimedOut
  send pay(id: String, cents: Money, proof: String, timeout: Duration)
    -> Posted(String) | TimedOut | UncertainCrash
  send readonly lookup(id: String, timeout: Duration) -> Found(String) | TimedOut
}
event { Cancel }
task Transfer(id: String, gross: Money) -> Outcome uses Bank {
  let proof: String = await Bank.approve(id, timeout: 5s) as Authorizing {
    Approved(p) => resume p
    TimedOut => retry
    on Cancel => return Cancelled
  }

  let receipt: String = await Bank.pay(id, gross, proof, timeout: 5s) as Paying {
    ignore Cancel
    Posted(r) => resume r
    TimedOut | UncertainCrash => await Bank.lookup(id, timeout: 2s) as Looking {
      ignore Cancel
      Found(r) => resume r
      TimedOut => retry
    }
  }

  return Paid(ResultPair { proof: proof, receipt: receipt, net: gross - fee(gross) })
}
contract {
  liveness resolve_write: always (in Paying ~> (in Looking || in Returned))
  assumes lookup: "Lookup uses the original bank operation and supplies its authoritative receipt."
}
`;
const compiler=resolve(import.meta.dirname,"../../compiler");
const read=f=>readFileSync(f,"utf8");

async function statement(bin,file,dbPath,expected) {
  const {bindings:{transferMachine:m},digest}=await compile(bin,file);
  const plan=inductionPlan(bin,file,digest),h=plan.handlers.find(x=>x.event==="Bank.pay::Posted");
  const slot=h.routes[0].updates["saved.#as_Paid.net"];
  assert.ok(slot);
  assert.equal(plan.assignments.open,0);
  const script=plan.smt+"\n(assert "+h.domain+")\n(assert "+h.valid+")\n(assert "+h.routes[0].when+
    ")\n(assert (= "+h.vars["start.gross"]+" 500))\n(check-sat)\n(assert (distinct "+slot+" "+expected+"))\n(check-sat)\n";
  assert.equal(execFileSync("z3",["-in"],{input:script,encoding:"utf8"}).trim(),"sat\nunsat");
  const db=new SqliteGammaStore({dbPath,bootId:"first",nowMs:()=>0});
  try {
    db.createInstance(m,"transfer",{id:"p-7",gross:500});
    for (const [kind,reply,payload] of [["Bank.approve","Approved","ok"],["Bank.pay","Posted","paid"]]) {
      const claims=db.claimPendingOutbox("transfer",0,m.protocol.command);
      assert.equal(claims.length,1);
      const [c]=claims;
      assert.equal(c.kind,kind);
      if (kind==="Bank.pay") assert.equal(c.payload.cents,500);
      const input={kind:kind+"::"+reply,payload,attemptId:c.attemptId,claimGen:c.claimGen};
      assert.equal(db.dispatchEvent(m,"transfer",input).accepted,true);
    }
  } finally {db.close();}
  const next=new SqliteGammaStore({dbPath,bootId:"restarted",nowMs:()=>1});
  try {
    assert.deepEqual(next.getState("transfer").state,
      {tag:"Returned",value:{tag:"Paid",value:{net:expected,proof:"ok",receipt:"paid"}}});
  } finally {next.close();}
}

function temporary(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-statement-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("the bank sees gross while a reopened statement carries the source calculation",async t=>{
  const dir=temporary(t),file=join(dir,"transfer.gamma");
  for (const [op,n] of [["-",495],["+",505]]) {
    writeFileSync(file,source.replace("gross - fee","gross "+op+" fee"));
    await statement(gamma,file,join(dir,n+".sqlite"),n);
  }
});

test("reject a printer that turns subtraction into addition before writing output",async t=>{
  const dir=temporary(t),file=join(dir,"transfer.gamma"),out=join(dir,"saved.ts");
  for (const name of ["src","starter"]) cpSync(join(compiler,name),join(dir,name),{recursive:true});
  const path=join(dir,"src/codegen_ts.rs"),text=read(path);
  const target='return format!("$arith({op:?}, {}, {})",';
  assert.equal(text.split(target).length,2);
  writeFileSync(path,text.replace(target,'let op = if op == "-" { "+" } else { op.as_str() }; '+target));
  const bin=join(dir,"altered"),{version}=JSON.parse(read(join(compiler,"package.json")));
  execFileSync("rustc",["--edition=2021","-C","debuginfo=0","src/main.rs","-o",bin],
    {cwd:dir,env:{...process.env,CARGO_MANIFEST_DIR:compiler,CARGO_PKG_VERSION:version}});
  writeFileSync(file,source);
  writeFileSync(out,"previous output");
  for (const args of [["build",file,out],["__induction-plan",file]]) {
    const r=spawnSync(bin,args,{encoding:"utf8"});
    assert.equal(r.status,1);
    assert.equal(r.stdout,"");
    assert.match(r.stderr,/^internal compiler error at Gamma line 33: emitted TypeScript state disagrees with its transition\s*$/);
    assert.equal(read(out),"previous output");
  }
  const r=spawnSync(bin,["review",file,"--json"],{encoding:"utf8",maxBuffer:8<<20});
  assert.notEqual(r.status,0);
  const report=JSON.parse(r.stdout);
  assert.ok(["failed","unverified"].includes(report.status));
  assert.match(r.stdout,/emitted TypeScript state disagrees/);
  writeFileSync(file,source.replace("gross - fee","gross + fee"));
  await statement(bin,file,join(dir,"addition.sqlite"),505);
});

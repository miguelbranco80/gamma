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
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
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

const notice=`module Notice
version 1
type Identity = String where self != ""
type Route { payer: Identity, recipient: Identity }
external Desk {
  emit notify(payer_id: Identity, recipient_id: Identity)
}
event { Close }
states v1 { Open(Route) terminal Done }
machine Notice uses Desk {
  init(route: Route) => enter Open(route)
  state Open(route) {
    on Close => {
      let alias = route.recipient
      emit Desk.notify(recipient_id: alias, payer_id: route.payer)
      enter Done
    }
  }
}
`;

test("a notification keeps its named arguments when a saved route reopens",async t=>{
  const dir=temporary(t),file=join(dir,"notice.gamma");
  for (const swap of [false,true]) {
    const edited=notice.replace("alias = route.recipient","alias = route.payer")
      .replace("payer_id: route.payer","payer_id: route.recipient");
    writeFileSync(file,swap?edited:notice);
    const {bindings:{noticeMachine:m}}=await compile(gamma,file);
    const dbPath=join(dir,String(swap)+".sqlite");
    const db=new SqliteGammaStore({dbPath,bootId:"accept",nowMs:()=>0});
    try {db.createInstance(m,"letter",{route:{payer:"p-1",recipient:"r-2"}});}
    finally {db.close();}
    const next=new SqliteGammaStore({dbPath,bootId:"restart",nowMs:()=>1});
    try {
      const calls=[];
      const runner=createRunner(m,next,{execEmit(c){calls.push({at:next.getState("letter").state.tag,...c});}});
      assert.equal(runner.dispatch("letter",{kind:"Close",eventId:"close-1"}).accepted,true);
      const payload=swap?{payerId:"r-2",recipientId:"p-1"}:{payerId:"p-1",recipientId:"r-2"};
      assert.deepEqual(calls,[{at:"Done",kind:"Desk.notify",payload}]);
    } finally {next.close();}
  }
});

// Compile changes in pairs only when the two source programs exercise
// disjoint printer paths. Every fault must fail for its specific reason.
function faultyPrinter(dir,alter) {
  for (const name of ["src","starter"]) cpSync(join(compiler,name),join(dir,name),{recursive:true});
  const path=join(dir,"src/codegen_ts.rs");
  let text=read(path);
  function edit(target,replacement) {
    assert.equal(text.split(target).length,2,target);
    text=text.replace(target,()=>replacement);
  }
  alter(edit);
  writeFileSync(path,text);
  const bin=join(dir,"altered"),{version}=JSON.parse(read(join(compiler,"package.json")));
  execFileSync("rustc",["--edition=2021","-C","debuginfo=0","src/main.rs","-o",bin],
    {cwd:dir,env:{...process.env,CARGO_MANIFEST_DIR:compiler,CARGO_PKG_VERSION:version}});
  return bin;
}

function rejected(bin,file,out,program,line,reason) {
  writeFileSync(file,program);
  writeFileSync(out,"previous output");
  for (const args of [["build",file,out],["__induction-plan",file],["__core-plan",file]]) {
    const r=spawnSync(bin,args,{encoding:"utf8"});
    assert.equal(r.status,1);
    assert.equal(r.stdout,"");
    assert.equal(r.stderr.trim(),"internal compiler error at Gamma line "+line+": emitted TypeScript "+reason);
    assert.equal(read(out),"previous output");
  }
  const r=spawnSync(bin,["review",file,"--json"],{encoding:"utf8",maxBuffer:8<<20});
  assert.notEqual(r.status,0);
  const report=JSON.parse(r.stdout);
  assert.ok(["failed","unverified"].includes(report.status));
  assert.ok(r.stdout.includes("emitted TypeScript "+reason));
}

test("withhold output and proof for the wrong operator or the right value in the wrong slot",async t=>{
  const dir=temporary(t),file=join(dir,"transfer.gamma"),out=join(dir,"saved.ts");
  const bin=faultyPrinter(dir,edit=>{
    const target='return format!("$arith({op:?}, {}, {})",';
    edit(target,'let op = if op == "-" { "+" } else { op.as_str() }; '+target);
    edit(`let fields: Vec<_> = args.iter().map(|a| {
                    format!("{}: {}", to_camel(&a.param.name), emit_argument(a, sealed_records))`,
      `let fields: Vec<_> = args.iter().zip(args.iter().rev()).map(|(a, value)| {
                    format!("{}: {}", to_camel(&a.param.name), emit_argument(value, sealed_records))`);
  });
  rejected(bin,file,out,source,33,"state disagrees with its transition");
  rejected(bin,join(dir,"notice.gamma"),out,notice,15,"command disagrees with its operation or arguments");
  writeFileSync(file,source.replace("gross - fee","gross + fee"));
  await statement(bin,file,join(dir,"addition.sqlite"),505);
});

// The two versions differ only in how the closing event is represented.
// Each branch and each handler reaches Done. Only one sends a notification.
const decision=`module Notice
version 1
external Desk { emit notify() }
event { Close(Bool) }
states v1 { Open terminal Done }
machine Notice uses Desk {
  init() => enter Open
  state Open {
    on Close(notify) => {
      if notify { emit Desk.notify() enter Done } else { enter Done }
    }
  }
}
`;
const dispatch=decision.replace("Close(Bool)","Notify Quiet")
  .replace(/on Close\(notify\)[^]*?\n    }/,
    "on Notify => { emit Desk.notify() enter Done }\n    on Quiet => { enter Done }");

test("after restart, the right close action owns the notification",async t=>{
  const dir=temporary(t),file=join(dir,"close.gamma");
  for (const [program,events] of [
    [decision,[{kind:"Close",payload:false},{kind:"Close",payload:true}]],
    [dispatch,[{kind:"Quiet"},{kind:"Notify"}]],
  ]) {
    writeFileSync(file,program);
    const {bindings:{noticeMachine:m}}=await compile(gamma,file);
    const dbPath=join(dir,events[0].kind+".sqlite");
    const first=new SqliteGammaStore({dbPath,bootId:"accept",nowMs:()=>0});
    try {for (const id of ["0","1"]) first.createInstance(m,id,{});}
    finally {first.close();}
    const next=new SqliteGammaStore({dbPath,bootId:"restart",nowMs:()=>1});
    try {
      const seen=[];
      for (const [i,event] of events.entries()) {
        const id=String(i);
        const runner=createRunner(m,next,{execEmit(c){seen.push([id,next.getState(id).state.tag,c.kind]);}});
        assert.equal(runner.dispatch(id,{...event,eventId:"e"+id}).accepted,true);
        assert.equal(next.getState(id).state.tag,"Done");
      }
      assert.deepEqual(seen,[["1","Done","Desk.notify"]]);
    } finally {next.close();}
  }
});

test("reject a correct body attached to the wrong branch or event",t=>{
  const dir=temporary(t),out=join(dir,"saved.ts");
  const bin=faultyPrinter(dir,edit=>{
    edit("Exit::Branch { cond, yes: then_block, no: else_block } => {",
      "Exit::Branch { cond, yes: else_block, no: then_block } => {");
    edit("for on in &state.reactions {",
      "for (on, labels) in state.reactions.iter().zip(state.reactions.iter().rev()) {");
    edit("for pat in on.patterns {","for pat in labels.patterns {");
  });
  rejected(bin,join(dir,"decision.gamma"),out,decision,10,"conditional disagrees with its arms");
  rejected(bin,join(dir,"dispatch.gamma"),out,dispatch,9,"dispatch disagrees with its handlers");
});

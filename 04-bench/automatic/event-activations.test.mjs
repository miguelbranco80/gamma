// Independent caller values and exact SQLite effects. The solver's
// model does not select the accepted and refused control inputs.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {ContractError,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRefusals} from "../../compiler/bin/model/event-refusal.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const switchboard=`module Dispatch version 1
event { Send { n: Int, mode: Option<Int> } }
external Box {
  send readonly audit(n: Int, timeout: Duration) -> Done | TimedOut
  send readonly red(n: Int, timeout: Duration) -> Done | TimedOut
  send readonly blue(n: Int, timeout: Duration) -> Done | TimedOut
}
states v1 { Ready Waiting terminal Finished }
machine Dispatch uses Box {
  init() => enter Ready
  state Ready {
    on Send(e) => {
      send Box.audit(e.n, timeout: 1s)
      if let Some(m) = e.mode {
        send Box.red(e.n, timeout: 2s)
      } else {
        send Box.blue(e.n, timeout: 3s)
      }
      enter Waiting
    }
  }
  state Waiting {
    ignore Send
    on Box.audit::{Done | TimedOut} | Box.red::{Done | TimedOut} | Box.blue::{Done | TimedOut} => enter Finished
  }
}
contract {
  enforce audit_ok on Box.audit(n) => n <= 0
  enforce red_ok on Box.red(n) => n > 0
  enforce blue_ok on Box.blue(n) => n <= 0
}`;
const audit="      send Box.audit(e.n, timeout: 1s)\n";
const red="        send Box.red(e.n, timeout: 2s)";
const blue="        send Box.blue(e.n, timeout: 3s)";
const alternative="      } else {\n"+blue+"\n      }";
const prior=switchboard.replace("Ready Waiting","Ready(Option<Int>) Waiting")
  .replace("enter Ready","enter Ready(None)").replace("state Ready","state Ready(saved)").replace("e.mode","saved");
const hidden=prior.replace(red,blue).replace(alternative,"      }\n"+red);
const rare=switchboard.replace("Box.red(n) => n > 0","Box.red(n) => n > 0 || n == -71911");
const solve=script=>execFileSync("z3",["-in","-smt2"],{encoding:"utf8",input:script}).trim().split("\n");

async function trial(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-activation-")),file=join(dir,"switch.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true}),{digest}=plan;
  const report=JSON.parse(JSON.stringify(await eventRules(gamma,file,digest,dir)));
  const rows=checkedRefusals(report,digest), lines=eventRuleLines(report,digest);
  const script=({refusal:{conflict:{proof}}})=>{
    const text=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(text),proof.digest);
    assert.deepEqual(solve(text),proof.expected);
    return text;
  };
  return {plan,report,rows,lines,file,script};
}

async function send(file,tests) {
  const {machine}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"manual",nowMs:()=>41});
  try {
    store.createInstance(machine,"case",{});
    for (const [n,present,expected] of tests) {
      const mode=present ? {tag:"Some",value:8} : {tag:"None"};
      const submit=()=>store.dispatchEvent(machine,"case",{kind:"Send",eventId:"retry",payload:{n,mode}});
      if (expected) assert.ok(submit().accepted);
      else assert.throws(submit,ContractError);
      const rows=store.db.prepare("SELECT kind,payload_json FROM outbox ORDER BY attempt_id").all();
      const commands=(expected??[]).map(item=>{
        const [kind,value]=Array.isArray(item)?item:[item,n];
        return ["Box."+kind,{n:value}];
      });
      assert.deepEqual(rows.map(r=>[r.kind,JSON.parse(r.payload_json)]),commands);
      assert.equal(store.db.prepare("SELECT count(*) AS n FROM consumed_events").get().n,Number(!!expected));
      assert.equal(store.getState("case").state.tag,expected?"Waiting":"Ready");
    }
  } finally {store.close();}
}

test("two incompatible calls on one activation leave another selection free to commit",async t=>{
  const {plan,report,rows,file,script,lines}=await trial(t,switchboard);
  assert.equal(rows.length,1);
  const [{refusal}]=rows, {sites,activation,proof}=refusal.conflict;
  assert.deepEqual(sites.map(s=>[s.operation,s.alone]),[["Box.audit","sat"],["Box.red","sat"]]);
  assert.deepEqual(activation,{index:0,line:19,inactive:[{operation:"Box.blue",line:17}]});
  assert.equal(refusal.inputs.at(-1).event.payload.mode.tag,"Some");
  assert.deepEqual(refusal.commands.map(c=>c.timeoutMs),[1000,2000]);
  assert.deepEqual(proof.expected,["unsat","sat","sat","sat","sat","unsat","unsat","sat"]);
  const text=script(rows[0]);
  assert.match(lines.at(-1),/Only Box.audit L13, Box.red L15 active.*Inactive .*Box.blue L17.*Other combinations/);
  await send(file,[[-8,true],[0,true],[8,true],[0,false,["audit","blue"]]]);
  // Free the two request arguments from the shared decision. The
  // formerly incompatible guards can then choose their own values.
  const changed=text.replaceAll(/\(= x\d+ xg[01]_\d+\)/g,"true");
  assert.equal(solve(changed).at(-3),"sat");
  activation.inactive.pop();
  assert.deepEqual(checkedRefusals(report,plan.digest),[]);
});

test("an unrelated send remains off even if its activation is possible in an arbitrary saved state",async t=>{
  const {plan,rows,file,script}=await trial(t,hidden);
  assert.equal(rows.length,1);
  assert.equal(rows[0].refusal.prior.value.tag,"None");
  assert.deepEqual(rows[0].refusal.conflict.activation.inactive.map(s=>s.operation),["Box.blue"]);
  const text=script(rows[0]),tag=plan.handlers.find(h=>h.event==="Send").vars["saved.#isSome"];
  const changed=text.replaceAll("(= "+tag+" false)","(= "+tag+" true)");
  assert.deepEqual(solve(changed).slice(-2),["sat","unsat"]);
  await send(file,[[0,false],[1,true]]);
});

test("pin each source exit and every distinct selection, including absent inputs",async t=>{
  const both=switchboard.replace("Box.blue(n) => n <= 0","Box.blue(n) => n > 0");
  const r=await trial(t,both);
  assert.deepEqual(r.rows.map(x=>x.refusal.inputs.at(-1).event.payload.mode.tag).sort(),["None","Some"]);
  assert.equal(new Set(r.rows.map(x=>x.refusal.conflict.proof.file)).size,2);
  r.rows.forEach(r.script);
  const branch=switchboard.replace("on Send(e) => {","on Send(e) => if e.n > 0 { stay Ready } else {");
  const second=await trial(t,branch);
  assert.equal(second.rows.length,1);
  assert.equal(second.rows[0].refusal.conflict.activation.index,1);
  second.script(second.rows[0]);
  await send(second.file,[[0,true],[0,false,["audit","blue"]]]);
  const solo=switchboard.replace(audit,"").replace("Box.blue(n) => n <= 0","Box.blue(n) => n != n");
  const single=await trial(t,solo);
  assert.deepEqual(single.rows[0].refusal.conflict.sites.map(s=>s.operation),["Box.blue"]);
  assert.equal(single.rows[0].refusal.inputs.at(-1).event.payload.mode.tag,"None");
  single.script(single.rows[0]);
  await send(single.file,[[1,false],[1,true,["red"]]]);
});

test("a rare admission, an unreachable selection and mutually exclusive guards cannot justify review",async t=>{
  for (const [source,pass] of [
    [rare,[-71911,true,["audit","red"]]],
    [prior,[-2,true,["audit","blue"]]],
    [switchboard.replace(audit,""),[1,true,["red"]]],
    [switchboard.replace(blue,red).replace("Box.red(n) => n > 0","Box.red(n) => n <= 0"),[-3,false,["audit","red"]]]
  ]) {
    const {report,rows,lines,file}=await trial(t,source);
    assert.equal(report.status,"analyzed",report.error);
    assert.deepEqual(rows,[]);
    assert.deepEqual(lines,[]);
    await send(file,[pass]);
  }
});

test("only a proved activation with an independent rollback changes the review verdict",async t=>{
  for (const [source,blocked] of [[switchboard,true],[rare,false]]) {
    const {file}=await trial(t,source);
    const run=spawnSync(gamma,["review",file,"--brief"],{encoding:"utf8",timeout:90000});
    assert.equal(run.status,Number(blocked),run.stderr);
    assert.match(run.stdout,blocked?/^REVIEW.*\n.*Only Box.audit L13, Box.red L15 active/:/^ANALYZED/);
    assert.doesNotMatch(run.stdout,/No typed.*handler|every.*Send.*fails/);
  }
});

for (const damage of ["caller","rollback"])
  test("a changed "+damage+" invalidates a refusal with the same ordered commands",async t=>{
    const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
    t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
      if (event.kind!=="Send") return dispatch.call(this,m,id,event,...args);
      if (damage==="caller") {
        const copy=structuredClone(event);
        copy.payload.mode.value++;
        return dispatch.call(this,m,id,copy,...args);
      }
      try { return dispatch.call(this,m,id,event,...args); }
      catch (error) {
        this.db.prepare("INSERT INTO consumed_events(instance_id,event_id) VALUES(?,?)").run(id,event.eventId);
        throw error;
      }
    });
    const {report,rows,lines}=await trial(t,switchboard);
    assert.equal(report.status,"disagreement",report.error);
    assert.match(report.error,damage==="caller"?/Different deciding input/:/changed durable work/);
    assert.deepEqual(rows,[]);
    assert.deepEqual(lines,[]);
  });

test("the original payout has no conflict for either partial cancellation",async()=>{
  const file=resolve(import.meta.dirname,"../exp2-payout/payout.gamma");
  const {digest}=inductionPlan(gamma,file), report=await eventRules(gamma,file,digest);
  assert.equal(report.status,"analyzed",report.error);
  assert.equal(report.activationExplored.questions,2);
  assert.deepEqual(checkedRefusals(report,digest),[]);
});

// 254 proper nonempty combinations. The cap leaves remaining questions
// unexamined. A truncated search must never manufacture a refusal.
test("the extra search has its own finite query budget",async t=>{
  const names=Array.from({length:8},(_,i)=>"call"+i);
  const source=`module Many version 1
event { Send { ${names.map(k=>k+": Option<Int>").join(", ")} } }
external Box {
  ${names.map(k=>"send readonly "+k+"(n: Int, timeout: Duration) -> Done | TimedOut").join("\n  ")}
}
states v1 { Ready Waiting terminal Finished }
machine Many uses Box {
  init() => enter Ready
  state Ready {
    on Send(e) => {
      ${names.map(k=>"if let Some(n) = e."+k+" { send Box."+k+"(n, timeout: 1s) }").join("\n      ")}
      enter Waiting
    }
  }
  state Waiting {
    ignore Send
    on ${names.map(k=>"Box."+k+"::{Done | TimedOut}").join(" | ")} => enter Finished
  }
}
contract {
  ${names.map(k=>"enforce "+k+"_ok on Box."+k+"(n) => n <= 0").join("\n  ")}
}`;
  const {report,rows}=await trial(t,source);
  const {masks,questions,truncated,stores,limits}=report.activationExplored;
  assert.equal(masks,254);
  assert.ok(truncated && questions>0 && questions<=limits.questions);
  assert.equal(stores,0);
  assert.deepEqual(rows,[]);
});

test("all guard directions and both selections agree with 48 independent SQLite dispatches",async t=>{
  for (let bits=0;bits<8;bits++) {
    const positive=i=>!!(bits & (1<<i));
    let i=0;
    const source=switchboard.replace(/=> n (?:<=|>) 0/g,()=>positive(i++)?"=> n > 0":"=> n <= 0");
    assert.equal(i,3);
    const {file,rows,report}=await trial(t,source);
    assert.equal(report.status,"analyzed",report.error);
    const expected=[];
    for (const [op,present,index] of [["red",true,1],["blue",false,2]]) {
      if (positive(0)!==positive(index)) expected.push("Box."+op);
      for (const n of [-1,0,1]) {
        const ok=(n>0)===positive(0) && (n>0)===positive(index);
        await send(file,[[n,present,ok?["audit",op]:undefined]]);
      }
    }
    assert.deepEqual(rows.map(x=>x.refusal.conflict.sites[1].operation).sort(),expected.sort());
  }
});

test("the active inventory must be distinct and guarded even when an idle sibling can be omitted",async t=>{
  for (const source of [
    switchboard.replace(blue,red),
    switchboard.replace("  enforce audit_ok on Box.audit(n) => n <= 0","")
  ]) {
    const {report,rows}=await trial(t,source);
    assert.equal(report.status,"analyzed");
    assert.deepEqual(rows,[]);
    assert.equal(report.activationExplored.questions,0);
  }
  const idle=switchboard.replace("  enforce blue_ok on Box.blue(n) => n <= 0","");
  const {rows,file,script}=await trial(t,idle);
  assert.equal(rows.length,1);
  assert.equal(rows[0].refusal.conflict.activation.inactive[0].operation,"Box.blue");
  script(rows[0]);
  await send(file,[[0,true],[0,false,["audit","blue"]]]);
});

test("two exits can send the same operations to the same state while only one combination is blocked",async t=>{
  const body=switchboard.slice(switchboard.indexOf(audit),switchboard.indexOf("      enter Waiting"));
  const good=body.replace("Box.red(e.n,","Box.red(1,");
  const source=switchboard.replace("on Send(e) => {","on Send(e) => if e.n == 0 {\n"+good+
    "      enter Waiting\n    } else {");
  const {rows,file,script}=await trial(t,source);
  assert.equal(rows.length,1);
  assert.equal(rows[0].refusal.conflict.activation.index,1);
  assert.notEqual(rows[0].refusal.inputs.at(-1).event.payload.n,0);
  script(rows[0]);
  await send(file,[[-2,true],[2,true],[0,true,["audit",["red",1]]]]);
});

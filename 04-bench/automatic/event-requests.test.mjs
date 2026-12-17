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

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const pair=`module Rail
version 1
event { Route(Int) }
external Sign {
  send turn(lane: Int, timeout: Duration) -> Set | TimedOut | UncertainCrash
  send align(lane: Int, timeout: Duration) -> Set | TimedOut | UncertainCrash
}
states v1 { Choosing Turning terminal Off }
machine Rail uses Sign {
  init() => enter Choosing
  state Choosing after 2s => Stop {
    on Stop => enter Off
    on Route(n) => {
      send Sign.turn(n, timeout: 1s)
      send Sign.align(n, timeout: 1s)
      enter Turning
    }
  }
  state Turning {
    ignore Route
    on Sign.turn::{Set | TimedOut | UncertainCrash} | Sign.align::{Set | TimedOut | UncertainCrash} => enter Off
  }
}
contract {
  enforce left on Sign.turn(n) => n <= 0
  enforce right on Sign.align(n) => n > 0
}`;

async function trial(t,source=pair) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-requests-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"rail.gamma");
  writeFileSync(file,source);
  const {digest}=inductionPlan(bin,file);
  const report=JSON.parse(JSON.stringify(await eventRules(bin,file,digest,dir)));
  const lines=eventRuleLines(report,digest);
  return {report,digest,file,dir,lines};
}

async function dispatch(file,values) {
  const {machine}=await enforcedProgram(bin,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    store.createInstance(machine,"desk",{});
    const send=payload=>store.dispatchEvent(machine,"desk",{kind:"Route",payload,eventId:"id"});
    for (const payload of values.reject??[]) {
      assert.throws(()=>send(payload),ContractError);
      for (const table of ["outbox","consumed_events"])
        assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM "+table).get().n,0);
    }
    if ("pass" in values) {
      assert.equal(send(values.pass).state.tag,"Turning");
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n,2);
    }
  } finally { store.close(); }
}

test("two individually satisfiable guards share one caller and cannot pass together",async t=>{
  const {report,digest,file,dir,lines}=await trial(t);
  const [{refusal}]=checkedRefusals(report,digest);
  const {sites,failed,proof}=refusal.conflict;
  assert.match(lines.at(-1),/Sign.turn L14, Sign.align L15 cannot pass .* together/);
  assert.deepEqual(sites.map(s=>s.alone),["sat","sat"]);
  assert.deepEqual(sites.map(s=>s.operation),refusal.commands.map(c=>c.kind));
  assert.equal(refusal.rule.operation,sites[failed].operation);
  assert.deepEqual(proof.expected,["sat","sat","sat","sat","unsat","sat"]);
  const script=join(dir,proof.file);
  assert.equal(hash(readFileSync(script,"utf8")),proof.digest);
  assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split("\n"),proof.expected);
  await dispatch(file,{reject:[-1,0,1]});
  const run=spawnSync(bin,["review",file,"--brief","--out",join(dir,"brief")],{encoding:"utf8",timeout:90000});
  assert.equal(run.status,1,run.stderr);
  assert.match(run.stdout,/Sign.turn L14, Sign.align L15 cannot pass .* together/);
  report.singleExits[0].refusal.commands.reverse();
  assert.deepEqual(checkedRefusals(report,digest),[]);
});

test("an admitted pair survives shifts, rare overlap and different guard-only strings",async t=>{
  const text=pair.replaceAll("Int","String").replace("n <= 0",'n == "south"').replace("n > 0",'n != "north"');
  for (const [source,pass] of [[pair.replace("Sign.align(n,","Sign.align(n+1,"),0],
    [pair.replace("n > 0","n > 0 || n == -718219"),-718219],[text,"south"]]) {
    const {report,file,lines}=await trial(t,source);
    assert.deepEqual(lines,[]);
    assert.match(report.singleExits[0].reason,/permits joint admission/);
    await dispatch(file,{pass});
  }
  const {lines}=await trial(t,text.replace("!=","=="));
  assert.match(lines.at(-1),/cannot pass .* together/);
});

test("ambiguous occurrences and missing guards stay open",async t=>{
  for (const source of [pair.replace("send Sign.align(n,","send Sign.turn(n,"),
    pair.replace("  enforce right on Sign.align(n) => n > 0","")]) {
    const {report,lines}=await trial(t,source);
    assert.deepEqual(lines,[]);
    assert.equal(report.singleExits[0].status,"open");
    assert.equal(report.singleExplored.stores,0);
  }
});

test("the same SQLite rejection on a changed command list is a disagreement",async t=>{
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  proto.dispatchEvent=function(machine,...args) {
    return dispatch.call(this,{...machine,step(...xs) {
      const d=machine.step(...xs);
      d.outboxCmds[1].timeoutMs++;
      return d;
    }},...args);
  };
  try {
    const {report,lines}=await trial(t);
    assert.equal(report.status,"disagreement");
    assert.match(report.error,/Different direct requests/);
    assert.deepEqual(lines,[]);
  } finally { proto.dispatchEvent=dispatch; }
});

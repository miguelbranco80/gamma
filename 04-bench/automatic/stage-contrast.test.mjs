import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";

import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {checkedStageContrasts,shortStage,stageContrast,stageContrastLines} from "../../compiler/bin/model/stage-contrast.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
// A deliberate code change. The old value should stop working.
const source=`module Rotate
version 1
event { Change { next_code: String } Finish { access_code: String, count: Nat } }
states v1 { Initial Later(String) terminal Done }
machine Rotate(initial: String) {
  init() => enter Initial
  state Initial {
    on Finish(x) => {
      if x.access_code == initial { enter Done }
      else { stay Initial }
    }
    on Change(x) => {
      if x.next_code != initial { enter Later(x.next_code) }
      else { stay Initial }
    }
  }
  state Later(key) {
    ignore Change
    on Finish(x) => {
      if x.access_code != key { stay Later(key) }
      else { enter Done }
    }
  }
}
view v1 -> String { Initial => "old" Later => "new" Done => "used" }
`;

async function sample(t,text=source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-stage-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"test.gamma");
  writeFileSync(file,text);
  const {digest}=inductionPlan(gamma,file);
  const e={eventRules:await eventRules(gamma,file,digest)};
  assert.equal(e.eventRules.status,"analyzed",e.eventRules.error);
  const run=()=>stageContrast(gamma,file,digest,e);
  const report=JSON.parse(JSON.stringify(await run()??null));
  if (report) assert.ok(["sampled","open"].includes(report.status),report.error);
  return {file,digest,e,run,report,rows:checkedStageContrasts(report,digest)};
}

test("a deliberate rotation changes which value reaches the same terminal",async t=>{
  const {rows,report,digest}=await sample(t);
  assert.equal(rows.length,1);
  const [r]=rows, [a,b]=r.messages;
  assert.equal(report.explored.stores,4);
  assert.equal(r.prefix.length,1);
  assert.equal(a.event.payload.accessCode,r.prefix[0].init.initial);
  assert.equal(b.event.payload.accessCode,r.trigger.event.payload.nextCode);
  assert.notEqual(a.event.payload.accessCode,b.event.payload.accessCode);
  assert.deepEqual(b,{...a,event:{...a.event,payload:{...a.event.payload,accessCode:b.event.payload.accessCode}}});
  assert.notEqual(a.event.eventId,r.trigger.event.eventId);
  assert.deepEqual(r.before.runs.map(run=>run.state.tag),["Done","Initial"]);
  assert.deepEqual(r.after.runs.map(run=>run.state.tag),["Later","Done"]);
  assert.deepEqual(r.after.runs[0].state,r.after.prior);
  assert.match(shortStage(report,digest),/Finish.access_code.*Done.*Initial.*start.initial.*Change.*Later.*saved value/);
  const [line]=stageContrastLines(report,digest);
  assert.match(line,/four fresh SQLite runs.*only before Change.*only afterward/);
  assert.doesNotMatch(line,/bug|mistake|should|unauthorized|owner|guarantee/i);
});

test("independent host with fixed inputs sees the expected four outcomes and consumed IDs",async t=>{
  const {file,rows:[r]}=await sample(t);
  const {bindings}=await compile(gamma,file);
  for (const [late,value,tag,view] of [[false,"A","Done","used"],[false,"B","Initial","old"],
      [true,"A","Later","new"],[true,"B","Done","used"]]) {
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"start",nowMs:()=>0});
    const runner=createRunner(bindings.rotateMachine,store,{});
    try {
      runner.create("row",{initial:"A"});
      if (late) assert.equal(runner.dispatch("row",{kind:"Change",payload:{nextCode:"B"},eventId:"change"}).accepted,true);
      const event={kind:"Finish",payload:{accessCode:value,count:19},eventId:"try"};
      assert.equal(runner.dispatch("row",event).accepted,true);
      const state=runner.getState("row").state;
      assert.deepEqual(state,tag==="Later"?{tag,value:"B"}:{tag});
      assert.equal(bindings.rotateViews.v1(state),view);
      assert.deepEqual(store.db.prepare("SELECT event_id FROM consumed_events ORDER BY rowid").all()
        .map(x=>x.event_id),late?["change","try"]:["try"]);
      const recorded=(late?r.after:r.before).runs[Number(value==="B")];
      assert.equal(recorded.state.tag,tag);
      assert.equal(recorded.views.v1,view);
    } finally {store.close();}
  }
});

test("equal saved data, an unchanged comparison and different terminal states do not qualify",async t=>{
  for (const text of [source.replace("Later(x.next_code)","Later(initial)"),
      source.replace("!= key","!= initial"),
      source.replace("terminal Done","terminal Done terminal Other")
        .replace("else { enter Done }","else { enter Other }").replace('Done => "used"','Done | Other => "used"')]) {
    const {rows,report,digest}=await sample(t,text);
    assert.deepEqual(rows,[]);
    assert.equal(shortStage(report,digest),undefined);
    assert.deepEqual(stageContrastLines(report,digest),[]);
  }
});

test("a renamed numeric field and the reverse branch order also work",async t=>{
  const text=source.replaceAll("access_code","item_id").replaceAll("Finish","Choose")
    .replaceAll(": String",": Nat").replace("Later(String)","Later(Nat)")
    .replace("if x.item_id != key { stay Later(key) }\n      else { enter Done }",
      "if x.item_id == key { enter Done }\n      else { stay Later(key) }");
  const {rows,report,digest}=await sample(t,text);
  assert.equal(rows.length,1);
  assert.match(shortStage(report,digest),/Choose.item_id.*Done/);
  assert.equal(typeof rows[0].messages[0].event.payload.itemId,"number");
});

test("stale rules, a changed source and altered SQLite evidence are never printed",async t=>{
  const {e,run,file,report,digest}=await sample(t);
  assert.equal(shortStage(report,"old"),undefined);
  for (const mutate of [r=>r.after.runs.reverse(),r=>r.messages[0].event.payload.count++,
      r=>r.trigger.atMs++,r=>r.before.key="saved",r=>r.prefix[0].init.initial="stale"]) {
    const copy=structuredClone(report);
    mutate(copy.rows[0]);
    assert.deepEqual(checkedStageContrasts(copy,digest),[]);
    assert.equal(shortStage(copy,digest),undefined);
    assert.deepEqual(stageContrastLines(copy,digest),[]);
  }
  const rules=e.eventRules.rows;
  rules[0].examples[0].inputs[0].atMs++;
  assert.equal(await run(),undefined);
  rules[0].examples[0].inputs[0].atMs--;
  writeFileSync(file,source.replace("!= key","!= initial"));
  assert.equal((await run()).status,"unverified");
});

test("a lost caller receipt during the later run is a disagreement",async t=>{
  const {run,digest}=await sample(t);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args){
    const result=dispatchEvent.apply(this,args);
    this.db.exec("DELETE FROM consumed_events WHERE (SELECT COUNT(*) FROM consumed_events)=2");
    return result;
  });
  const report=await run();
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(report.explored.stores,3);
  assert.match(report.error,/SQLite saved different/);
  assert.deepEqual(stageContrastLines(report,digest),[]);
});

test("the ordinary review uses only the checked stage example in all three views",async t=>{
  const {file}=await sample(t), out=file+".report";
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const r=JSON.parse(readFileSync(out+"/report.json"));
  assert.equal(r.status,"analyzed");
  const {stageContrast:report,currentInduction:{digest}}=r.evidence;
  const [line]=stageContrastLines(report,digest), short=shortStage(report,digest);
  const decisions=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert(line && short);
  assert(full.includes(line));
  assert(decisions().includes(line));
  assert(brief(r).includes(short),brief(r));
  report.rows[0].trigger.event.eventId="edited";
  assert(!decisions().includes(line));
  assert(!brief(r).includes(short));
});

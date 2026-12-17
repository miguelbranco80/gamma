import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {ContractError,SqliteGammaStore} from "@gamma/runtime";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const rail=`module Rail
version 1
event { Route(Int) }
external Sign {
  send turn(lane: Int, timeout: Duration) -> Set | TimedOut | UncertainCrash
}
states v1 { Choosing Turning terminal Off }
machine Rail uses Sign {
  init() => enter Choosing
  state Choosing after 2s => Stop {
    on Stop => enter Off
    on Route(n) => if n > 0 {
      send Sign.turn(n, timeout: 1s)
      enter Turning
    } else { stay Choosing }
  }
  state Turning {
    ignore Route
    on Sign.turn::{Set | TimedOut | UncertainCrash} => enter Off
  }
}
contract {
  enforce direction on Sign.turn(n) => n < 0
}`;

async function trial(t,source=rail) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-refused-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"rail.gamma");
  writeFileSync(file,source);
  const {digest}=inductionPlan(bin,file);
  const report=JSON.parse(JSON.stringify(await eventRules(bin,file,digest,dir)));
  assert.equal(existsSync(join(dir,"event-rule-1.smt2")),report.rows[0].status==="proved");
  return {report,digest,lines:eventRuleLines(report,digest),file,dir};
}

test("one concrete caller refusal explains an open table without claiming a universal rejection",async t=>{
  const {report,digest,lines}=await trial(t);
  assert.deepEqual(checkedRules(report,digest),[]);
  assert.equal(report.status,"analyzed");
  assert.equal(lines.length,2);
  assert.match(lines[1],/Last input at \d+ ms · Route \d+\./);
  assert.match(lines[0],/Open .*Route .*one SQLite trial, direction L23 blocked Sign.turn/);
  const {refusal}=report.rows[0];
  assert.equal(refusal.prior.tag,"Choosing");
  assert.ok(refusal.inputs.at(-1).event.payload>0);
  assert.equal(refusal.rule.operation,"Sign.turn");
  assert.deepEqual(eventRuleLines(report,digest+"x"),[]);
  refusal.rule.line++;
  assert.deepEqual(eventRuleLines(report,digest),[]);
  const ok=await trial(t,rail.replace("=> n < 0","=> n > 0"));
  assert.equal(checkedRules(ok.report,ok.digest).length,1);
  assert.equal(ok.report.rows[0].refusal,undefined);
});

for (const mutation of ["skips refusal","changes a timer","consumes the input"]) {
  test("a store that "+mutation+" cannot corroborate the model rejection",async t=>{
    const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
    let hits=0;
    proto.dispatchEvent=function(machine,id,event) {
      try { return dispatch.call(this,machine,id,event); }
      catch (e) {
        if (!(e instanceof ContractError)) throw e;
        hits++;
        if (mutation==="skips refusal") return {accepted:true,emits:[],state:this.getState(id).state};
        if (mutation==="changes a timer") this.db.prepare("UPDATE timers SET due_at_ms=due_at_ms+1").run();
        else this.db.prepare("INSERT INTO consumed_events (instance_id,event_id) VALUES (?,?)").run(id,event.eventId);
        throw e;
      }
    };
    try {
      const {report,lines}=await trial(t);
      assert.equal(hits,1);
      assert.equal(report.status,"disagreement",report.error);
      assert.deepEqual(lines,[]);
    } finally { proto.dispatchEvent=dispatch; }
  });
}

test("the short report shows the refused transaction only with its own inputs",async t=>{
  const {file,dir}=await trial(t);
  const out=join(dir,"review");
  const text=execFileSync(bin,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  assert.match(text,/One SQLite trial · Choosing \+ Route \d+ · direction L23 blocked Sign.turn\. Rolled back\./);
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  assert.equal(text,brief(r,out)+"\n");
  const x=r.evidence.eventRules.rows[0];
  x.refusal.inputs.at(-1).event.payload=-100;
  assert.doesNotMatch(brief(r,out),/blocked Sign.turn/);
});

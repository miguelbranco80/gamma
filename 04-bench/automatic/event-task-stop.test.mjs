import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const root=resolve(import.meta.dirname,"../.."),bin=join(root,"compiler/bin/gamma");
const path=f=>join(root,"04-bench",f+".gamma");
const pay="exp4-payments/payout",pub="exp5-publish/publish";
const payouts=pay.slice(0,pay.lastIndexOf("/")+1);
const read=name=>readFileSync(path(name),"utf8");
const digest=file=>inductionPlan(bin,file).digest;
async function run(file,peer) {
  const d=digest(file);
  const result=await eventRules(bin,file,d,undefined,{direct:true,peer});
  const report=JSON.parse(JSON.stringify(result));
  const rows=checkedRules(report,d,{direct:true});
  return {report,rows,text:eventRuleLines(report,d).join("\n"),digest:d};
}

test("the caller commits on its real ticket and retires the earlier request before handoff",async()=>{
  for (const [name,writer,work,port] of [
    [pay,payouts+"writer","Approvals.check","Ledger.record"],
    [pay+"-v2",payouts+"writer","Approvals.check","Ledger.record"],
    [pub,"exp5-publish/indexer","Objects.inspect","Catalog.publish"],
  ]) {
    const {report,rows:[r],text,digest:d}=await run(path(name));
    assert.equal(report.writer,digest(path(writer)));
    assert.equal(r.claim.taskStop,port);
    assert.equal(r.claim.event,"Cancel");
    assert.match(text,/next = Cancelled/);
    assert.ok(text.includes("no call to "+port+" on this ticket"));
    assert.ok(text.includes("Retired "+work+" in storage"));
    const [ex]=r.examples;
    assert.equal(ex.caller.writer,report.writer);
    assert.equal(ex.caller.id,ex.inputs[0].init.operation);
    assert.equal(ex.caller.version,2);
    assert.equal(ex.caller.waiting,null);
    assert.deepEqual(ex.caller.state,{tag:"Returned",value:{tag:"Cancelled"}});
    assert.deepEqual(ex.retired,[{attemptId:1,kind:work,status:"Cancelled"}]);
    for (const change of [
      x=>x.writer+="x",x=>x.direct[0].examples[0].retired.pop(),
      x=>x.direct[0].examples[0].caller.id="other",x=>delete x.direct[0].claim.taskStop
    ]) {
      const stale=structuredClone(report);
      change(stale);
      assert.deepEqual(checkedRules(stale,d,{direct:true}),[]);
      assert.deepEqual(eventRuleLines(stale,d),[]);
    }
  }
});

test("a caller edit is visible even with a matching ticket and an unchanged Writer",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-terminal-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"payout.gamma");
  writeFileSync(file,read(pay).replace("on Cancel => return Cancelled","on Cancel => return Declined"));
  writeFileSync(join(dir,"protocol.gamma"),read(payouts+"protocol"));
  const missing=await run(file);
  assert.equal(missing.report.direct[0].status,"open");
  assert.deepEqual(missing.rows,[]);
  assert.deepEqual((await run(file,path("exp5-publish/indexer"))).rows,[]);
  const {rows,text}=await run(file,path(payouts+"writer"));
  assert.equal(rows[0].examples[0].state.value.tag,"Declined");
  assert.match(text,/next = Declined/);
  assert.doesNotMatch(text,/next = Cancelled/);
});

for (const [name,sql] of [
  ["lost input receipt","DELETE FROM consumed_events"],
  ["incorrect retirement","UPDATE outbox SET status='Settled' WHERE status='Cancelled'"],
  ["altered task owner","UPDATE machine_owners SET machine_name='Other'"],
]) test("withdraw the linked result on "+name,async t=>{
  const proto=SqliteGammaStore.prototype, original=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args){
    const result=original.apply(this,args);
    changed+=this.db.prepare(sql).run().changes;
    return result;
  });
  const {report,rows}=await run(path(pay));
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(rows,[]);
});

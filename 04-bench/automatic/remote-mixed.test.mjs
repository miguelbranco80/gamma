import assert from "node:assert/strict";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkBuffered} from "../../compiler/bin/model/remote-fifo-run.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const successes=["Crew.dispatch::Issued","Crew.find::Found"];
const events=t=>t.batch.before.map(x=>x.kind).join(",");
const pair=(row,order)=>row.buffered.find(t=>events(t)===order && t.state.tag==="Sending");

async function inspect(t,text) {
  const {file}=fixture(t,text);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file)));
  const rows=checkedRemoteRules(report,report.digest);
  assert.equal(report.status,"analyzed",report.error);
  assert.ok(rows.length);
  return {rows,report};
}

// Independent shop rules. The result depends on the position of the
// first new notice. Later events can no longer update that order.
function shop(row,t) {
  const e=row.examples[t.example], order=e.prior.value;
  const ticket=e.inputs.at(-1).event.payload;
  let yard=order.yard, next;
  const kept=[];
  for (const event of t.batch.before) {
    if (next) kept.push(event);
    else if (event.kind==="Move") yard=event.payload.yard;
    else if (event.payload.number>order.notice) next={notice:event.payload.number,yard};
  }
  assert.deepEqual(t.batch.order[0].next,
    {tag:"Ready",value:{latest:order.notice,yard:order.yard,ticket}});
  assert.deepEqual(t.batch.inbox,kept);
  const pending=t.outbox.filter(x=>x.status==="Pending");
  assert.deepEqual(pending.map(x=>[x.kind,x.payload]),next?
    [["Crew.dispatch",{serial:e.context.serial,order:next}]]:[]);
  assert.deepEqual(t.state,next?{tag:"Sending",value:next}:
    {tag:"Ready",value:{latest:order.notice,yard,ticket}});
  assert.deepEqual(t.views,{v1:next?"Sending to "+yard:ticket});
}

test("both successful replies need every ordered pair and every observed destination",async t=>{
  const {report,rows}=await inspect(t,sources.original);
  assert.equal(rows.length,6);
  for (const event of successes) {
    const row=rows.find(r=>r.event===event);
    assert.deepEqual(row.buffered.map(t=>events(t)+"/"+t.state.tag).sort(),[
      "Move,Move/Ready","Move,Notice/Ready","Move,Notice/Sending",
      "Notice,Move/Ready","Notice,Move/Sending","Notice,Notice/Ready","Notice,Notice/Sending"
    ]);
    for (const trial of row.buffered) shop(row,trial);
    const early=pair(row,"Move,Notice"), late=pair(row,"Notice,Move");
    assert.notEqual(early.state.value.yard,late.state.value.yard);
    assert.equal(early.batch.inbox.length,0);
    assert.equal(late.batch.inbox.length,1);
    assert.equal(late.batch.order[2].deferred,true);
    const text=remoteBranches(event,row).join("\n");
    assert.match(text,/before caller replay.*next.ticket = input/);
    assert.match(text,/Move then Notice · Ready → commit Sending · Crew.dispatch Pending/);
    assert.match(text,/Notice then Move · Ready → commit Sending · Crew.dispatch Pending · 1 still buffered/);
    assert.doesNotMatch(text,/two earlier Move inputs/);
  }
  for (const edit of [
    r=>r.buffered.pop(), r=>r.buffered.reverse(), r=>r.buffered[1]=r.buffered[0],
    r=>pair(r,"Notice,Move").batch.inbox.pop(),
    r=>pair(r,"Move,Notice").batch.order.reverse(),
    r=>pair(r,"Notice,Move").batch.order.at(-1).deferred=false,
    r=>r.claim.fifo.mixed.find(x=>x.tag==="Sending").actions[0].action="ignore",
  ]) {
    const copy=structuredClone(report);
    const row=copy.rows.find(r=>r.buffered);
    edit(row);
    assert.throws(()=>checkBuffered(row));
    assert.deepEqual(checkedRemoteRules(copy,copy.digest),[]);
  }
});

test("the original yard on a first dispatch breaks the independent order rule",async t=>{
  const {rows}=await inspect(t,sources["7b01"]);
  for (const event of successes) {
    const row=rows.find(r=>r.event===event);
    assert.throws(()=>shop(row,pair(row,"Move,Notice")),assert.AssertionError);
    shop(row,pair(row,"Notice,Move"));
  }
});

test("a new order can lose a later move while the shop is sending",async t=>{
  const {rows}=await inspect(t,sources.f9ad);
  const row=rows.find(r=>r.event==="Crew.find::Found"), trial=pair(row,"Notice,Move");
  assert.equal(trial.batch.order.at(-1).ignored,true);
  assert.deepEqual(trial.batch.inbox,[]);
  assert.throws(()=>shop(row,trial),assert.AssertionError);
});

test("two identical notices can be the only pair with no new dispatch",async t=>{
  const {rows}=await inspect(t,sources["9bdd"]);
  const row=rows.find(r=>r.event===successes[0]);
  const trial=row.buffered.find(t=>events(t)==="Notice,Notice" && t.state.tag==="Ready");
  assert.equal(trial.batch.before[0].payload.number,row.examples[0].prior.value.notice);
  assert.deepEqual(trial.batch.before[0],trial.batch.before[1]);
});

for (const damage of ["swap","remove","change"]) test("a mixed history disagrees with SQLite · "+damage,async t=>{
  const {file}=fixture(t,sources.original);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    const [a,b]=this.db.prepare("SELECT * FROM deferred_inbox ORDER BY seq").all();
    if (event.kind!==successes[0] || !b || JSON.parse(a.event_json).kind!=="Notice" ||
      JSON.parse(b.event_json).kind!=="Move") return dispatch.call(this,m,id,event,...args);
    if (damage==="swap") {
      const update=this.db.prepare("UPDATE deferred_inbox SET event_json=? WHERE seq=?");
      update.run(a.event_json,b.seq);
      update.run(b.event_json,a.seq);
      changed++;
    }
    const result=dispatch.call(this,m,id,event,...args);
    if (damage==="remove") changed+=this.db.prepare("DELETE FROM deferred_inbox").run().changes;
    if (damage==="change") changed+=this.db.prepare(
      "UPDATE outbox SET payload_json=json_set(payload_json,'$.order.yard','other') WHERE status='Pending'").run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed,report.error);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
});

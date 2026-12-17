import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {blockedReplies,blockedReplyLines,checkedBlockedReplies} from "../../compiler/bin/model/blocked-reply.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const starter=readFileSync(join(import.meta.dirname,"../../compiler/starter/main.gamma"),"utf8");
const changed=starter.replace("Ready => resume parcel","Ready => resume operation");
const ready="Desk.check::Ready";

test("a changed starter rejects a payload-free success for one request but accepts another",async t=>{
  const original=fixture(t,starter);
  assert.deepEqual((await blockedReplies(gamma,original.file)).rows,[]);
  const {file}=fixture(t,changed), {bindings,digest}=await compile(gamma,file);
  const result=await blockedReplies(gamma,file,digest);
  const [row]=checkedBlockedReplies(result,digest);
  assert.equal(row.event,ready);
  assert.deepEqual(row.answer,{tag:"Ready"});
  assert.equal(row.rule.name,"original_parcel");
  assert.equal(row.claim.payload.parcel,row.context.parcel);
  assert.notEqual(row.context.operation,row.context.parcel);
  const m=bindings.dispatchMachine;
  for (const parcel of ["same","other"]) {
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"direct",nowMs:()=>703});
    try {
      const runner=createRunner(m,store,{execEmit(){},async execSend(q) {
        assert.equal(q.kind,"Desk.check");
        return {tag:"Ready"};
      }});
      runner.create("order",{operation:"same",parcel});
      if (parcel==="other") {
        await assert.rejects(runner.pump("order"),e=>e instanceof ContractError && /original_parcel/.test(e.message));
        assert.equal(runner.getState("order").state.tag,"Checking");
      } else {
        await runner.pump("order");
        assert.equal(runner.getState("order").state.tag,"Printing");
      }
    } finally { store.close(); }
  }
});

for (const fault of ["skip input validation","skip exchange","skip decision","replace error",
  "alter owner","lose generation","settle despite failure","restore stale lease","accept duplicate"])
  test("a changed host cannot corroborate the claimed refusal · "+fault,async t=>{
    const {file}=fixture(t,changed), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
    let hits=0;
    t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
      if (event.kind!==ready) return dispatch.call(this,m,id,event,...args);
      const active=this.db.prepare("SELECT claim_gen FROM outbox WHERE attempt_id=1").get();
      if (fault==="accept duplicate") {
        const result=dispatch.call(this,m,id,event,...args);
        if (active.claim_gen!==event.claimGen) { hits++; return {...result,accepted:true,duplicate:false}; }
        return result;
      }
      // Only mutate the new read generation after a cold reopening.
      if (event.claimGen!==2) return dispatch.call(this,m,id,event,...args);
      hits++;
      const protocol={...m.protocol};
      if (fault==="skip input validation") protocol.event=()=>{};
      if (fault==="skip exchange") protocol.exchange=()=>{};
      if (fault==="skip decision") protocol.decision=()=>{};
      try { return dispatch.call(this,{...m,protocol},id,event,...args); }
      catch (err) {
        if (fault==="replace error") throw Object.assign(new Error(err.message),{name:err.name});
        if (fault==="alter owner") this.db.exec("UPDATE outbox SET instance_id='other'");
        if (fault==="lose generation") this.db.exec("UPDATE outbox SET claim_gen=1");
        if (fault==="settle despite failure") this.db.exec("UPDATE outbox SET status='Settled'");
        if (fault==="restore stale lease") this.db.exec("UPDATE outbox SET lease_until_ms=0");
        throw err;
      }
    });
    const report=await blockedReplies(gamma,file);
    assert.ok(hits,report.error);
    assert.equal(report.status,"disagreement",report.error);
    assert.deepEqual(checkedBlockedReplies(report,report.digest),[]);
    assert.deepEqual(blockedReplyLines(report,report.digest),[]);
  });

test("a viable Ready and a refused followup yield different one-file review verdicts",t=>{
  for (const [source,verdict] of [[starter,"analyzed"],[changed,"review"]]) {
    const {dir,file}=fixture(t,source), out=join(dir,"result");
    const run=spawnSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
    assert.ifError(run.error);
    assert.equal(run.stderr,"");
    assert.equal(run.status,verdict==="review"?1:0,run.stdout);
    const r=JSON.parse(readFileSync(join(out,"report.json")));
    assert.equal(r.status,verdict);
    const e=r.evidence, rows=checkedBlockedReplies(e.blockedReplies,e.currentInduction.digest);
    if (source===starter) {
      assert.equal(rows.length,0);
      assert.doesNotMatch(run.stdout,/Ready cannot commit/);
      continue;
    }
    assert.equal(rows.length,1);
    const [row]=rows, path=join(out,"current",row.proof.file);
    assert.equal(hash(readFileSync(path)),row.proof.digest);
    assert.equal(execFileSync("z3",[path],{encoding:"utf8"}).trim(),"sat\nunsat\nunsat");
    for (const text of [run.stdout,brief(r)]) {
      assert.match(text,/Desk\.check::Ready cannot commit/);
      assert.match(text,/Desk\.issue\.parcel differed from Desk\.check\.parcel and matched start\.operation/);
      assert.match(text,/original_parcel/);
    }
    assert.match(run.stdout,/Generation 2 also rolled back/);
  }
});

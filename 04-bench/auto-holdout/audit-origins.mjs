// Recreate each reported receipt without using the search, projection,
// replay helpers or recorded claims. Read the entire outbox independently.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {SqliteGammaStore} from "@gamma/runtime";

const wire=k=>k.replace(/_+([^_]?)/g,(_,c)=>c.toUpperCase());
const get=(v,k)=>k.split(".").reduce((value,name)=>value[wire(name)],v);
const supported=new Set(["string","boolean","number"]);

export function auditOrigins(machine,row,sum={}) {
  for (const k of ["histories","claims","replies","timeouts","alarms","restarts","callers","repeated","equal","different","unproved"])
    sum[k]??=0;
  const {claim:c,trials}=row;
  for (const [i,r] of c.routes.entries()) {
    const changes=[];
    assert.ok(trials[i].length);
    for (const {example:e,rows} of trials[i]) {
      const inputs=structuredClone(e.inputs), id="sample";
      let clock=0, last, before;
      const dir=inputs.some(x=>x.event?.kind.endsWith("::UncertainCrash")) && mkdtempSync(join(tmpdir(),"receipt-"));
      const dbPath=dir?join(dir,"state.db"):":memory:";
      let boot=0;
      const open=()=>new SqliteGammaStore({dbPath,bootId:"receipt"+(++boot),nowMs:()=>clock});
      let db=open();
      const calls=new Map();
      const watched={...machine,step(...args) {
        assert.equal(last,undefined);
        const [prior,event,,t,context]=args;
        last=structuredClone({prior,event,t,context});
        return machine.step(...args);
      }};
      try {
        assert.equal(inputs[0].atMs,0);
        assert.deepEqual(machine.extractContext(inputs[0].init),e.context);
        db.createInstance(watched,id,inputs[0].init);
        assert.deepEqual(db.getContext(id),e.context);
        for (const x of inputs.slice(1)) {
          const {atMs,event,claimAtMs}=x, {attemptId:n}=event;
          assert.ok(Number.isSafeInteger(atMs) && clock<=atMs);
          const prior=db.getState(id).state;
          if (n) {
            if (claimAtMs!==undefined) {
              assert.ok(claimAtMs>=clock && claimAtMs<=atMs);
              clock=claimAtMs;
            }
            for (const q of db.claimPendingOutbox(id,clock,machine.protocol.command)) {
              assert.ok(!calls.has(q.attemptId) && db.ownsClaim(q));
              assert.ok(q.safeUntilMs==null || q.safeUntilMs>clock);
              calls.set(q.attemptId,{...q,at:clock});
              sum.claims++;
            }
            const q=calls.get(n);
            assert.ok(q && db.ownsClaim(q));
            assert.deepEqual([q.kind,q.claimGen],[event.kind.split("::")[0],event.claimGen]);
            if (event.kind.endsWith("::UncertainCrash")) {
              assert.ok(!q.readonly && dir);
              db.close();
              db=open();
              const lost=db.findAbandonedDispatched(id,atMs);
              assert.deepEqual(lost,[{instanceId:id,attemptId:n,claimGen:q.claimGen,kind:q.kind,readonly:false}]);
              assert.deepEqual(event.payload,{attemptId:n});
              sum.restarts++;
            } else if (event.kind.endsWith("::TimedOut")) {
              assert.equal(atMs-q.at,q.timeoutMs);
              sum.timeouts++;
            } else {
              assert.doesNotMatch(event.kind,/::Expired$/);
              assert.ok(atMs-q.at<q.timeoutMs);
            }
            sum.replies++;
          } else if (event.timerId) {
            const [active]=db.findDueTimers(id,atMs);
            assert.deepEqual([active.timerId,active.name,active.dueAtMs],[event.timerId,event.kind,event.payload.at]);
            sum.alarms++;
          } else sum.callers++;
          clock=atMs;
          last=undefined;
          if (x===inputs.at(-1)) {
            // Record the boundary independently, before the receipt
            // can issue a new command of exactly the same operation.
            before=db.db.prepare("SELECT next_attempt_id AS next FROM envelopes WHERE id=?").get(id).next;
            assert.equal(before,e.schedule.nextAttemptId);
          }
          const result=db.dispatchEvent(watched,id,event);
          assert.ok(result.accepted && !result.duplicate && !result.deferred);
          if (last?.event.payload===undefined) delete last.event.payload;
          assert.deepEqual(last,{prior,event,t:clock,context:e.context});
        }
        const {state}=db.getState(id), event=last.event;
        assert.deepEqual([last.prior.tag,event.kind,state],[r.state,r.event,e.state]);
        assert.equal(state.tag,c.selector.to);
        if (c.selector.field)
          assert.equal(get({saved:state.value},c.selector.field),c.selector.literal);
        assert.equal(db.db.prepare("SELECT is_terminal FROM envelopes WHERE id=?").get(id).is_terminal,1);
        const actual=db.db.prepare(`SELECT attempt_id AS attemptId,kind,readonly,status,claim_gen AS claimGen,
          timeout_ms AS timeoutMs,safe_until_ms AS safeUntilMs,payload_json
          FROM outbox WHERE instance_id=? ORDER BY attempt_id`).all(id)
          .map(({payload_json,readonly,...x})=>({...x,payload:JSON.parse(payload_json),readonly:!!readonly}));
        assert.deepEqual(actual,rows);
        const writes=actual.filter(x=>x.kind===c.operation && x.attemptId<before);
        sum.histories++;
        if (r.one) assert.ok(r.prior && actual.filter(q=>q.kind===c.operation).length===1);
        if (!r.prior) {sum.unproved++;continue;}
        assert.ok(writes.length);
        if (writes.length>1) sum.repeated++;
        if (event.kind.split("::")[0]===c.operation)
          assert.ok(writes.some(q=>q.attemptId===event.attemptId));
        for (const q of writes) {
          assert.ok(!q.readonly);
          if (calls.has(q.attemptId)) assert.deepEqual(calls.get(q.attemptId).payload,q.payload);
          const vars={sent:q.payload,input:event.payload};
          for (const pair of r.pairs) {
            const queued=get(vars,pair.sent), received=get(vars,pair.input);
            assert.ok(supported.has(typeof queued) && typeof queued===typeof received);
            if (pair.equal) assert.equal(queued,received);
            if (queued===received) sum.equal++;
            else {
              sum.different++;
              changes.push({...pair,attemptId:q.attemptId,queued,received});
            }
          }
        }
      } finally {
        db.close();
        if (dir) rmSync(dir,{recursive:true,force:true});
      }
    }
    assert.deepEqual(changes,row.observations[i]);
  }
  return sum;
}

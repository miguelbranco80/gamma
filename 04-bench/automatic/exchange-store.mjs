// Drive the generated machine through SQLite, independently of the
// symbolic model, the proposal mechanism and the scripted host.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { SqliteGammaStore } from "@gamma/runtime";

export function reproduce(machine,row,side) {
  const {anchor,answer,inputs,request,write,others}=side;
  assert.deepEqual(inputs[anchor].event,answer);
  assert.equal(answer.kind,row.event);
  if (request) {
    assert.equal(request.kind,row.request);
    assert.equal(request.attemptId,answer.attemptId);
  } else assert.equal(row.source,"caller");
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>now});
  const id="sample", calls=new Map(), settled=new Set();
  function claim() {
    for (const c of db.claimPendingOutbox(id,now,machine.protocol.command)) {
      assert.ok(!calls.has(c.attemptId));
      calls.set(c.attemptId,{...c,atMs:now});
    }
  }
  try {
    const saved=db.db.prepare(`SELECT kind,status,claim_gen,timeout_ms,safe_until_ms,payload_json
      FROM outbox WHERE instance_id=? AND attempt_id=?`);
    db.createInstance(machine,id,inputs[0].init);
    for (const [i,{atMs,event}] of inputs.entries()) {
      if (!i) continue;
      assert.ok(atMs>=now);
      if (i===anchor) assert.equal(db.getState(id).state.tag,row.receivedIn);
      if (i===inputs.length-1) assert.equal(saved.get(id,write.attemptId),undefined);
      if (event.attemptId) claim();
      now=atMs;
      if (event.attemptId) {
        const c=calls.get(event.attemptId);
        assert.equal(c.kind,event.kind.split("::")[0]);
        assert.equal(c.claimGen,event.claimGen);
        assert.ok(now-c.atMs<c.timeoutMs);
        assert.equal(saved.get(id,c.attemptId).status,"Dispatched");
        assert.ok(!settled.has(c.attemptId));
        settled.add(c.attemptId);
      } else if (event.timerId) {
        const [timer]=db.findDueTimers(id,now);
        assert.deepEqual([timer.name,timer.timerId,timer.dueAtMs],[event.kind,event.timerId,event.payload.at]);
      }
      const step=db.dispatchEvent(machine,id,event);
      assert.ok(step.accepted && !step.duplicate && !step.deferred);
    }
    claim();
    const order=(a,b)=>a.attemptId-b.attemptId;
    const expected=[request,write,...others].filter(Boolean).sort(order);
    assert.deepEqual([...calls.values()].sort(order),expected);
    assert.equal(write.kind,row.operation);
    for (const c of expected) {
      const x=saved.get(id,c.attemptId);
      assert.equal(x.kind,c.kind);
      assert.deepEqual(JSON.parse(x.payload_json),c.payload);
      assert.equal(x.claim_gen,c.claimGen);
      assert.equal(x.timeout_ms,c.timeoutMs);
      assert.equal(x.safe_until_ms,c.safeUntilMs);
      // Each fixture here retires all earlier siblings on the final entry.
      assert.equal(x.status,c===write?"Dispatched":settled.has(c.attemptId)?"Settled":"Cancelled");
    }
  } finally { db.close(); }
}

function checkPair(machine,row,from) {
  const added=row.pairs.filter(p=>p.from===from);
  assert.equal(added.length,1);
  const [pair]=added,{before:a,after:b}=pair;
  const prefix=s=>s.inputs.slice(0,s.anchor+1);
  assert.equal(pair.samePrefix,isDeepStrictEqual(prefix(a),prefix(b)));
  assert.deepEqual(a.request?.payload,b.request?.payload);
  assert.deepEqual(a.answer.payload,b.answer.payload);
  assert.notDeepEqual(a.write.payload,b.write.payload);
  const get=(s,k)=>k.split(".").reduce((v,f)=>v[f],s.write.payload);
  for (const k of pair.changed) {
    assert.notEqual(get(a,k),undefined);
    assert.notEqual(get(b,k),undefined);
    assert.notDeepEqual(get(a,k),get(b,k));
  }
  for (const side of [a,b]) reproduce(machine,row,side);
  return pair;
}

export const checkContinuation=(machine,row)=>checkPair(machine,row,"continuation");

export function checkStart(machine,row) {
  const pair=checkPair(machine,row,"startVariation");
  const {before:a,after:b,change:{key}}=pair;
  assert.equal(pair.samePrefix,false);
  assert.equal(a.anchor,b.anchor);
  assert.deepEqual(a.answer,b.answer);
  const metadata=s=>s.inputs.slice(1).map(({atMs,event:{payload,...meta}})=>({atMs,...meta}));
  assert.deepEqual(metadata(a),metadata(b));
  const left=a.inputs[0].init, right=b.inputs[0].init;
  assert.notEqual(left[key],right[key]);
  assert.deepEqual({...left,[key]:right[key]},right);
  return pair;
}

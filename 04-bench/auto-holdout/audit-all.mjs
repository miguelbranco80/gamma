// Independently replay each reported standalone exchange, including
// retained single examples and both sides of every pair. The ordinary
// SQLite store performs its own admission, retirement and timer checks.
// No proof, search helper or scripted adapter supplies a dispatch.
import assert from "node:assert/strict";
import {isDeepStrictEqual as equal} from "node:util";
import {SqliteGammaStore} from "@gamma/runtime";

const wire=k=>k.replace(/_+([^_]?)/g,(_,c)=>c.toUpperCase());
const path=(obj,key)=>key.split(".").reduce((v,k)=>v?.[wire(k)],obj);
const order=(a,b)=>a.attemptId-b.attemptId;

function counts() {
  return {reports:0,rows:0,paired:0,pairs:0,examples:0,sides:0,starts:0,
    caller:0,replies:0,timeouts:0,firings:0,claims:0,cancelled:0,
    comparisons:0,differences:0,equalChecks:0,sameStartChecks:0,sameKeyChecks:0,
    continuations:0,identicalPrefix:0,continuationFields:0,
    startVariations:0,serviceChanges:0,startFields:0};
}

export function reproduce(machine,row,side,sum=counts()) {
  const {anchor,answer,inputs,request,write,others}=side;
  assert.ok(Number.isInteger(anchor) && anchor>=1 && anchor<inputs.length);
  assert.deepEqual(inputs[anchor].event,answer);
  assert.equal(answer.kind,row.event);
  if (!row.later) assert.equal(anchor,inputs.length-1);
  if (request) {
    assert.equal(row.source,"reply");
    assert.equal(request.kind,row.request);
    assert.equal(request.attemptId,answer.attemptId);
  } else assert.equal(row.source,"caller");
  assert.equal(write.kind,row.operation);
  assert.equal(write.readonly,false);

  let now=0;
  const id="sample", db=new SqliteGammaStore({dbPath:":memory:",bootId:"audit",nowMs:()=>now});
  const calls=new Map(), settled=new Set(), retired=new Set();
  // Observe the actual enter/stay distinction, including re-entry
  // into the very same state. Entry cancels every still-live sibling.
  const entries=[];
  const observed={...machine,step(...args) {
    const step=machine.step(...args);
    entries.push(step.entered);
    return step;
  }};
  function claim() {
    for (const c of db.claimPendingOutbox(id,now,machine.protocol.command)) {
      assert.ok(!calls.has(c.attemptId));
      assert.ok(c.safeUntilMs==null || now<c.safeUntilMs);
      calls.set(c.attemptId,{...c,atMs:now});
      sum.claims++;
    }
  }
  try {
    const saved=db.db.prepare(`SELECT kind,status,readonly,claim_gen,timeout_ms,safe_until_ms,payload_json
      FROM outbox WHERE instance_id=? AND attempt_id=?`);
    assert.equal(inputs[0].atMs,0);
    db.createInstance(observed,id,inputs[0].init);
    sum.starts++;
    for (const [i,{atMs,event}] of inputs.entries()) {
      if (!i) continue;
      assert.ok(Number.isSafeInteger(atMs) && atMs>=now);
      const state=db.getState(id).state.tag;
      assert.ok(Object.hasOwn(machine.source.states[state]?.on??{},event.kind));
      if (i===anchor) assert.equal(state,row.receivedIn);
      if (i===inputs.length-1) assert.equal(saved.get(id,write.attemptId),undefined);
      if (event.attemptId) claim();
      now=atMs;
      if (event.attemptId) {
        const c=calls.get(event.attemptId);
        assert.ok(c && !settled.has(c.attemptId) && !retired.has(c.attemptId));
        assert.equal(c.kind,event.kind.split("::")[0]);
        assert.equal(c.claimGen,event.claimGen);
        if (event.kind.endsWith("::TimedOut")) {
          assert.equal(now-c.atMs,c.timeoutMs);
          sum.timeouts++;
        } else assert.ok(now-c.atMs<c.timeoutMs);
        assert.equal(saved.get(id,c.attemptId).status,"Dispatched");
        settled.add(c.attemptId);
        sum.replies++;
      } else if (event.timerId) {
        const [timer]=db.findDueTimers(id,now);
        assert.deepEqual([timer.name,timer.timerId,timer.dueAtMs],[event.kind,event.timerId,event.payload.at]);
        sum.firings++;
      } else sum.caller++;
      const result=db.dispatchEvent(observed,id,event);
      assert.ok(result.accepted && !result.duplicate && !result.deferred);
      assert.equal(entries.length,1);
      if (entries.pop()) for (const n of calls.keys()) if (!settled.has(n)) retired.add(n);
    }
    claim();
    const expected=[request,write,...others].filter(Boolean).sort(order);
    assert.deepEqual([...calls.values()].sort(order),expected);
    for (const c of expected) {
      const x=saved.get(id,c.attemptId);
      assert.equal(x.kind,c.kind);
      assert.deepEqual(JSON.parse(x.payload_json),c.payload);
      assert.equal(x.readonly,Number(c.readonly));
      assert.equal(x.claim_gen,c.claimGen);
      assert.equal(x.timeout_ms,c.timeoutMs);
      assert.equal(x.safe_until_ms,c.safeUntilMs);
      const status=settled.has(c.attemptId)?"Settled":retired.has(c.attemptId)?"Cancelled":"Dispatched";
      assert.equal(x.status,status);
      if (c===request) assert.equal(status,"Settled");
      if (c===write) assert.equal(status,"Dispatched");
      if (row.insertedInput && c!==write && !row.pairs.some(p=>
        (p.from==="continuation" || p.from==="startVariation") && (p.before===side || p.after===side))) {
        assert.notEqual(status,"Dispatched");
        assert.ok(!inputs.some(i=>i.event?.kind?.endsWith("::TimedOut")));
      }
      if (status==="Cancelled") sum.cancelled++;
    }
    sum.sides++;
  } finally { db.close(); }
}

function compare(row,pair,sum) {
  const {before:a,after:b,changed}=pair;
  assert.deepEqual(a.request?.payload,b.request?.payload);
  assert.deepEqual(a.answer.payload,b.answer.payload);
  assert.notDeepEqual(a.write.payload,b.write.payload);
  const left=a.inputs[0].init,right=b.inputs[0].init;
  const alsoChanged=[];
  if (!equal(a.request,b.request) || !equal(a.answer,b.answer)) alsoChanged.push("exchange metadata");
  if (a.anchor!==b.anchor || !equal(a.inputs.slice(1),b.inputs.slice(1))) alsoChanged.push("input schedule");
  if (!equal(a.others,b.others)) alsoChanged.push("other requests");
  if (!equal(a.inputs[0],b.inputs[0])) alsoChanged.push("start");
  assert.deepEqual(pair.alsoChanged,alsoChanged);
  const prefix=s=>s.inputs.slice(0,s.anchor+1);
  if (pair.samePrefix!==undefined) assert.equal(pair.samePrefix,equal(prefix(a),prefix(b)));
  if (pair.sameDecision) for (const s of [a,b]) assert.equal(s.anchor,s.inputs.length-1);
  const fields=row.fields.filter(f=>row.pairs[f.pair]===pair);
  if (pair.from==="continuation") {
    sum.continuations++;
    sum.continuationFields+=fields.length;
    if (pair.samePrefix) sum.identicalPrefix++;
  }
  if (pair.from==="startVariation") {
    const {key,service}=pair.change;
    assert.equal(service,!!row.key && wire(row.key.slice(6))===key);
    assert.notEqual(left[key],right[key]);
    assert.deepEqual({...left,[key]:right[key]},right);
    assert.equal(a.anchor,b.anchor);
    assert.deepEqual(a.answer,b.answer);
    const metadata=s=>s.inputs.slice(1).map(({atMs,event:{payload,...rest}})=>({atMs,...rest}));
    assert.deepEqual(metadata(a),metadata(b));
    sum.startVariations++;
    sum.startFields+=fields.length;
    if (service) sum.serviceChanges++;
  }
  const actual=[];
  for (const f of row.fields) {
    const x=path(a.write.payload,f.name), y=path(b.write.payload,f.name);
    assert.notEqual(x,undefined);
    assert.notEqual(y,undefined);
    sum.comparisons++;
    if (!equal(x,y)) actual.push(f.name);
    if (f.determinedBy==="exchange") { assert.deepEqual(x,y); sum.equalChecks++; }
    if (f.determinedBy==="sameStart" && equal(left,right)) { assert.deepEqual(x,y); sum.sameStartChecks++; }
    if (f.determinedBy==="sameKey") {
      assert.ok(row.key?.startsWith("start."));
      const key=row.key.slice(6);
      assert.notEqual(path(left,key),undefined);
      assert.notEqual(path(right,key),undefined);
      if (equal(path(left,key),path(right,key))) { assert.deepEqual(x,y); sum.sameKeyChecks++; }
    }
  }
  assert.deepEqual(actual.toSorted(),changed.toSorted());
  sum.differences+=actual.length;
  sum.pairs++;
}

// Pass the same optional totals object for a whole corpus, or omit
// it for counts from one report. Aggregate only after every side passes.
export function auditAll(report,machine,totals={}) {
  assert.ok(["analyzed","no-replay"].includes(report.status));
  assert.equal(report.program.machine,machine.name);
  assert.equal(report.program.version,machine.version);
  const sum=counts();
  sum.reports++;
  for (const row of report.rows) {
    sum.rows++;
    if (row.pairs?.length) sum.paired++;
    if (row.reachability==="excluded") assert.ok(!row.example && !row.pairs?.length);
    for (const f of row.fields) {
      if (f.status==="varies") assert.ok(row.pairs[f.pair].changed.includes(f.name));
      if (f.status==="determined") assert.equal(f.determinedBy,"exchange");
      assert.notEqual(f.status,"disagreement");
    }
    if (row.example) { reproduce(machine,row,row.example,sum); sum.examples++; }
    for (const pair of row.pairs??[]) {
      for (const side of [pair.before,pair.after]) reproduce(machine,row,side,sum);
      compare(row,pair,sum);
    }
  }
  assert.equal(sum.sides,2*sum.pairs+sum.examples);
  assert.equal(sum.sides,sum.starts);
  for (const [k,n] of Object.entries(sum)) totals[k]=(totals[k]??0)+n;
  return totals;
}

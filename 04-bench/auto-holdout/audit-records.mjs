// Exercise the public runner independently of model replay. Feed only the
// reported inputs, then reconstruct each offer, FIFO and adapter handoff.
import assert from "node:assert/strict";
import {setImmediate} from "node:timers/promises";
import {isDeepStrictEqual as equal} from "node:util";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";

const wire=key=>key.split(".").map(k=>k.replace(/_+([^_]?)/g,(_,c)=>c.toUpperCase())).join(".");
const get=(x,key)=>key.split(".").reduce((v,k)=>v!=null && Object.hasOwn(v,k)?v[k]:undefined,x);
const integer=n=>{assert.ok(Number.isSafeInteger(n)); return BigInt(n);};

// Test the proposed amount and the next larger multiple directly.
function maximum(q,n,vars) {
  const field=k=>get(vars,wire(k)), number=k=>integer(field(k));
  const step=integer(q.factor), amount=integer(n);
  assert.ok(step>0n && amount>0n && amount%step===0n && q.upper.length>=2);
  for (const [a,b] of q.filters) {
    assert.equal(typeof field(a),"string");
    assert.equal(field(a),field(b));
  }
  for (const g of q.gates??[]) assert.ok(number(g.key)>integer(g.above));
  if (q.lower) assert.ok(amount>=number(q.lower.key)+(q.lower.strict?1n:0n));
  const caps=q.upper.map(({key,minus,offset})=>
    number(key)-(minus?number(minus):0n)-integer(offset??0)+integer(q.extra??0));
  caps.push(BigInt(Number.MAX_SAFE_INTEGER));
  assert.ok(caps.every(cap=>amount<=cap) && caps.some(cap=>cap<amount+step));
}

// Check the full field inventory against the generated wire schemas.
function schema({machine:m,layout:l},c) {
  function type(t) {
    if (typeof t==="string" && Object.hasOwn(l.types,t)) return type(l.types[t]);
    if (t?.[0]==="refined") return type(t[1]);
    return t;
  }
  function record(t,path,root) {
    const [prefix,...parts]=path.split(".");
    assert.equal(prefix,root);
    for (const k of parts) {
      assert.equal(type(t)[0],"record");
      t=type(t)[1][k];
    }
    assert.equal(t,c.record);
    assert.equal(type(t)[0],"record");
  }
  function leaves(t,path) {
    const d=type(t);
    if (typeof d==="string") return [path];
    assert.equal(d[0],"record");
    return Object.entries(d[1]).flatMap(([k,v])=>leaves(v,path?path+"."+k:k));
  }
  assert.equal(m.source.states[c.state].on[c.event],c.line);
  assert.equal(l.operations[c.operation].mode,"write");
  record(l.states[m.version][c.to],c.at,"saved");
  record(l.operations[c.operation].payload,c.sent,"sent");
  assert.deepEqual(c.fields,leaves(c.record,""));
  assert.ok(c.fields.includes(c.quantity));
  assert.deepEqual(c.kept,c.fields.filter(k=>c.kept.includes(k)));
}

// Track the next eligible FIFO item. Re-entering even the same state
// makes earlier blocked items eligible for a fresh replay attempt.
function transaction(machine,prior,event,atMs,steps,fifo) {
  const order=[];
  let cursor=fifo.length;
  for (const [i,s] of steps.entries()) {
    const {input,out}=s, deferred=!!out.deferred;
    assert.deepEqual(s.prior,prior);
    assert.equal(s.atMs,atMs);
    assert.deepEqual(input,i?fifo[cursor]:event);
    if (i) {
      if (deferred) cursor++;
      else fifo.splice(cursor,1);
    } else if (deferred) {
      const {eventId,...saved}=event;
      fifo.push(saved);
      cursor++;
    }
    const item={phase:i?"Replay":"Step",input,atMs,entered:out.entered,deferred,
      next:out.nextState,queued:out.outboxCmds.map(cmd=>cmd.attemptId)};
    if (!i || !deferred) item.ignored=!deferred && !Object.hasOwn(machine.source.states[prior.tag].on,input.kind);
    order.push(item);
    if (!deferred) prior=out.nextState;
    if (out.entered) cursor=0;
  }
  assert.ok(order.length && cursor===fifo.length);
  return {order,state:prior};
}

async function trial(machine,c,q,t,sum) {
  const id="sample", stop=new Error("End of sample"), rounds=[], steps=[], fifo=[];
  const inputs=structuredClone(t.inputs), start=inputs[0].init, calls=new Map(), queued=new Map();
  let now=0, error, latest, sent, order, pending;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"audit",nowMs:()=>now});
  function observe(out,context) {
    assert.deepEqual(context,start);
    assert.equal(out.emits.length,0);
    assert.equal(pending,undefined);
    pending=structuredClone(out);
    for (const cmd of out.outboxCmds) {
      assert.ok(!queued.has(cmd.attemptId));
      queued.set(cmd.attemptId,structuredClone(cmd));
    }
    return out;
  }
  const watched={...machine,
    init(...args) {
      const out=observe(machine.init(...args),args[3]);
      assert.ok(out.outboxCmds.every(cmd=>cmd.readonly));
      return out;
    },
    step(...args) {
      const [prior,event,,atMs,context]=args, input={...event};
      if (input.payload===undefined) delete input.payload;
      const out=observe(machine.step(...args),context);
      steps.push(structuredClone({prior,input,atMs,out}));
      return out;
    },
    protocol:{...machine.protocol,decision(...args) {
      assert.deepEqual(args.slice(0,3),[machine.version,pending,start]);
      machine.protocol.decision(...args);
      pending=undefined;
    }}
  };
  const row=n=>db.db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?").get(id,n);
  const runner=createRunner(watched,db,{
    execEmit(){assert.fail("Unexpected emission");},
    execSend(claim) {
      const {attemptId:n}=claim, reply=Promise.withResolvers();
      assert.ok(!calls.has(n) && !db.db.isTransaction && db.ownsClaim(claim));
      const cmd=queued.get(n), r=row(n);
      assert.deepEqual(claim,{...cmd,instanceId:id,claimGen:1,safeUntilMs:cmd.safeUntilMs??null});
      assert.ok(claim.safeUntilMs===null || claim.safeUntilMs>now);
      assert.deepEqual([r.status,r.boot_id,r.lease_until_ms,r.claim_gen,r.kind,r.readonly,r.timeout_ms,
        r.safe_until_ms,JSON.parse(r.payload_json)],["Dispatched",db.bootId,now+db.leaseDurationMs,1,
        cmd.kind,Number(cmd.readonly),cmd.timeoutMs,claim.safeUntilMs,cmd.payload]);
      calls.set(n,{reply,call:{...structuredClone(claim),atMs:now,boot:1}});
      if (cmd.readonly) sum.reads++;
      return reply.promise;
    }
  });
  async function settle() {
    await setImmediate();
    if (error) throw error;
  }
  async function pump() {
    rounds.push(runner.pump(id).catch(e=>{if (e!==stop) error??=e;}));
    await settle();
  }
  try {
    assert.deepEqual(inputs[0],{init:start,atMs:0});
    assert.ok(runner.create(id,start).accepted);
    assert.deepEqual(db.getContext(id),start);
    assert.equal(pending,undefined);
    for (let i=1;i<inputs.length;i++) {
      const {atMs,event}=inputs[i], {attemptId:n,timerId}=event;
      assert.deepEqual(inputs[i],{event,atMs});
      assert.ok(Number.isSafeInteger(atMs) && atMs>=now);
      const prior=runner.getState(id).state;
      if (n) {
        if (!calls.has(n)) await pump();
        assert.equal(steps.length,0);
        const {reply,call}=calls.get(n), [kind,tag]=event.kind.split("::");
        assert.ok(call.readonly && db.ownsClaim(call) && atMs-call.atMs<call.timeoutMs);
        assert.deepEqual([kind,event.claimGen],[call.kind,call.claimGen]);
        now=atMs;
        reply.resolve(event.payload===undefined?{tag}:{tag,value:event.payload});
        await settle();
        assert.equal(row(n).status,"Settled");
        assert.ok(!db.ownsClaim(call));
      } else if (timerId) {
        assert.equal(i,inputs.length-1);
        now=atMs;
        const due=db.findDueTimers(id,now);
        assert.deepEqual(due.map(d=>[d.timerId,d.name,d.dueAtMs]),[[timerId,event.kind,event.payload.at]]);
        await pump();
        assert.equal(db.db.prepare("SELECT status FROM timers WHERE timer_id=?").get(timerId).status,"Fired");
        sum.firings++;
      } else {
        now=atMs;
        const acc=runner.dispatch(id,event);
        assert.ok(acc.accepted && !acc.duplicate);
      }
      assert.equal(pending,undefined);
      const tx=transaction(machine,prior,event,now,steps.splice(0),fifo);
      assert.deepEqual(tx.state,runner.getState(id).state);
      assert.deepEqual(db.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
        .map(r=>JSON.parse(r.event_json)),fifo);
      order=tx.order;
      sum.replays+=order.length-1;
      if (prior.tag===c.state && event.kind===c.event) {
        assert.ok(n && !order[0].deferred && !order[0].ignored);
        latest=order[0].next.tag===c.to?{origin:i,prior,state:order[0].next}:undefined;
        if (latest) {
          assert.ok(order[0].entered);
          maximum(q,get({saved:latest.state.value},c.at+"."+c.quantity),
            {start,saved:prior.value,input:event.payload});
          sum.origins++;
        }
      }
      for (const item of order) for (const n of item.queued) if (!queued.get(n).readonly) {
        assert.ok(latest && !sent && i===inputs.length-1);
        sent=n;
        if (item.phase==="Replay") sum.replayedWrites++;
      }
    }
    assert.ok(sent && latest);
    assert.deepEqual(order.flatMap(item=>item.queued),[sent]);
    if (!calls.has(sent)) await pump();
    assert.equal(steps.length,0);
    const {call}=calls.get(sent);
    assert.ok(!call.readonly && call.kind===c.operation && db.ownsClaim(call));
    assert.deepEqual(db.db.prepare("SELECT attempt_id FROM outbox WHERE status IN ('Pending','Dispatched')")
      .all().map(r=>r.attempt_id),[sent]);
    assert.deepEqual({inputs,...latest,order,call},t);
    const offered=get({saved:latest.state.value},c.at), body=get({sent:call.payload},c.sent);
    let changed=false;
    for (const k of c.fields) {
      const a=get(offered,k), b=get(body,k);
      assert.ok(a!==undefined && b!==undefined);
      if (c.kept.includes(k)) { assert.deepEqual(a,b); sum.proved++; }
      if (!equal(a,b)) { changed=true; sum.differences++; }
      sum.comparisons++;
    }
    if (changed) sum.changedWrites++;
    sum.trials++;
  } finally {
    for (const {reply} of calls.values()) reply.reject(stop);
    await Promise.all(rounds);
    db.close();
    if (error) throw error;
  }
}

// Accumulate totals only after every trial for this program passes.
export async function auditRecords(e,p,report=e.offeredRecords,totals={}) {
  const sum={reports:1,rows:0,trials:0,reads:0,origins:0,firings:0,replays:0,
    replayedWrites:0,comparisons:0,proved:0,differences:0,changedWrites:0};
  for (const part of [report,e.quantities,e.remoteRules]) assert.equal(part.digest,p.info.digest);
  assert.ok(!p.machine.local && e.quantities.rows.length);
  assert.equal(e.quantities.status,"proved");
  assert.equal(e.remoteRules.status,"analyzed");
  assert.equal(report.status,report.rows.length?"analyzed":"open");
  for (const {claim:c,proof,trials} of report.rows) {
    schema(p,c);
    assert.ok(trials.length && proof.digest && c.sites.length && c.sites.every(n=>Number.isSafeInteger(n) && n>0));
    const q=e.quantities.rows.find(x=>x.proof.digest===c.requires);
    const r=e.remoteRules.rows.find(x=>x.proof?.digest===q.reply);
    assert.ok(r.complete && r.status==="proved" && r.mode==="read");
    for (const k of ["state","event","line","to"]) {
      assert.equal(c[k],q.claim[k]);
      if (k!=="to") assert.equal(c[k],r[k]);
    }
    assert.equal(wire(q.claim.field),c.at+"."+c.quantity);
    assert.deepEqual(q.proof.expected,["sat","sat","unsat","unsat"]);
    assert.deepEqual(proof.expected,["sat","unsat","sat","unsat",
      ...c.fields.map(k=>c.kept.includes(k)?"unsat":"sat")]);
    for (const [i,t] of trials.entries()) {
      assert.ok(!trials.slice(0,i).some(u=>equal(u.inputs,t.inputs)));
      await trial(p.machine,c,q.claim,t,sum);
    }
    sum.rows++;
  }
  for (const [k,n] of Object.entries(sum)) totals[k]=(totals[k]??0)+n;
  return totals;
}

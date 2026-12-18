// Observe actual claim checks and accepted replies across worker boots.
// Each trial owns a fresh one-instance SQLite database.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";

export function observer(program,instance) {
  const {bindings,digest}=program;
  const machine=Object.entries(bindings).find(([k])=>k.endsWith("Machine"))[1];
  const views=Object.entries(bindings).find(([k])=>k.endsWith("Views"))[1];
  const handed=[],delivered=[];
  function watch(store) {
    const current=store.checkHandoff.bind(store),dispatch=store.dispatchEvent.bind(store);
    store.checkHandoff=(command,claimedAt,now)=>{
      const live=current(command,claimedAt,now);
      if (live) handed.push({command:structuredClone(command),now,boot:store.bootId});
      return live;
    };
    store.dispatchEvent=(m,id,event)=>{
      assert.equal(m,machine);
      assert.equal(id,instance);
      const input=structuredClone(event);
      const result=dispatch(m,id,event);
      if (result.accepted && !result.deferred && !result.duplicate && input.attemptId!==undefined)
        delivered.push({input,instance:id,boot:store.bootId});
      return result;
    };
  }
  function snapshot(path) {
    const db=new DatabaseSync(path,{readOnly:true});
    try {
      const states=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON instance_id=id").all();
      const work=db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
      return {digest,states,work,handed,delivered};
    } finally {db.close();}
  }
  function inspect(data,operation,loss) {
    const {states,work,handed,delivered}=data;
    assert.equal(data.digest,digest);
    assert.equal(states.length,1);
    const [s]=states,state=JSON.parse(s.state_json);
    assert.deepEqual([s.id,s.instance_id,s.machine_name,s.schema_ver],[instance,instance,machine.name,machine.version]);
    machine.protocol.state(s.schema_ver,state);
    machine.protocol.context(JSON.parse(s.context_json));
    assert.equal(!!s.is_terminal,machine.terminalTags.has(state.tag));
    assert.equal(work.length,new Set(work.map(r=>r.attempt_id)).size);
    assert.ok(work.every(r=>r.instance_id===instance && r.attempt_id<s.next_attempt_id));
    assert.equal(handed.length,new Set(handed.map(x=>x.command.attemptId)).size);
    assert.equal(delivered.length,new Set(delivered.map(x=>x.input.attemptId)).size);
    for (const {command:c,boot} of handed) {
      const r=work.find(x=>x.attempt_id===c.attemptId);
      assert.ok(r);
      assert.deepEqual([instance,c.instanceId,c.kind,c.claimGen,c.readonly,c.timeoutMs,c.safeUntilMs,c.payload,boot],
        [r.instance_id,r.instance_id,r.kind,r.claim_gen,!!r.readonly,r.timeout_ms,r.safe_until_ms,JSON.parse(r.payload_json),r.boot_id]);
    }
    assert.equal(delivered.length,work.filter(r=>r.status==="Settled").length);
    for (const {input,instance:id,boot} of delivered) {
      assert.equal(id,instance);
      assert.equal(input.timerId,undefined);
      assert.ok(machine.inputs.replies.has(input.kind));
      const sent=handed.find(x=>x.command.attemptId===input.attemptId);
      assert.ok(sent);
      const c=sent.command;
      assert.deepEqual([input.kind.split("::")[0],input.claimGen],[c.kind,c.claimGen]);
      assert.ok(work.some(r=>r.attempt_id===c.attemptId && r.status==="Settled"));
      assert.equal(input.kind.endsWith("::Expired"),c.safeUntilMs!==null && c.safeUntilMs<=sent.now);
      assert.equal(boot!==sent.boot,input.kind.endsWith("::UncertainCrash"));
      if (boot!==sent.boot) assert.deepEqual(input.payload,{attemptId:c.attemptId});
      machine.protocol.event(input);
    }
    const failures=delivered.filter(({input})=>[operation+"::TimedOut",operation+"::UncertainCrash"].includes(input.kind));
    assert.equal(failures.length,Number(!!loss));
    if (loss) {
      const [{input}]=failures;
      assert.equal(input.kind,operation+"::"+loss);
      assert.ok(handed.some(x=>x.command.attemptId===input.attemptId && !x.command.readonly));
    }
    const events=delivered.map(({input})=>input.kind);
    return {terminal:!!s.is_terminal,value:views.v1(state),events,loss};
  }
  return {machine,watch,snapshot,inspect};
}

// A wrong build, another instance and a late or mismatched reply must
// each defeat the audit, even if the final text was left unchanged.
export function controls(obs,data,op,loss) {
  const chosen=x=>x.delivered.find(r=>r.input.kind===op+"::"+loss);
  const attempt=x=>chosen(x).input.attemptId;
  const row=x=>x.work.find(r=>r.attempt_id===attempt(x));
  const claim=x=>x.handed.find(h=>h.command.attemptId===attempt(x));
  const other=[...obs.machine.inputs.replies].find(e=>!e.startsWith(op+"::"));
  for (const change of [
    x=>x.digest="another", x=>x.states[0].instance_id=x.states[0].id="another",
    x=>x.states[0].machine_name="another", x=>x.states[0].is_terminal=0,
    x=>chosen(x).input.claimGen++, x=>chosen(x).input.attemptId++,
    x=>chosen(x).instance="another", x=>chosen(x).input.timerId=123,
    x=>claim(x).command.instanceId="another", x=>claim(x).command.claimGen++,
    x=>row(x).claim_gen++, x=>row(x).boot_id="another", x=>row(x).status="Dispatched",
    x=>chosen(x).input.kind=other??"Other.call::"+loss,
    x=>chosen(x).input.kind=op+"::"+(loss==="TimedOut"?"UncertainCrash":"TimedOut"),
    x=>x.delivered.push(chosen(x)), x=>x.handed[0].command.payload={different:true},
  ]) {
    const altered=structuredClone(data);
    change(altered);
    assert.throws(()=>obs.inspect(altered,op,loss),assert.AssertionError);
  }
}

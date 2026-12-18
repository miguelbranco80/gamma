// Resume two already accepted SQLite histories under a common host schedule.
// Every answer here comes from a local stub. No recipient is contacted.
import assert from "node:assert/strict";
import {copyFileSync,existsSync,mkdtempSync,readFileSync,statSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";
import {SqliteGammaStore,createRunner} from "../../runtime/src/index.ts";
import {observer} from "./loss-history-store.mjs";

function reply({kind,payload:q},mode,original) {
  const refused=mode==="refuse";
  if (kind==="Press.book") return refused?{tag:"Gone"}:
    {tag:"Reserved",value:{order:q.order,press:q.quote.press,ticket:q.quote.ticket}};
  if (kind==="Locker.release") return refused?{tag:"Refused"}:
    {tag:"Released",value:{slot:mode==="fixed"?original:q.slot,slip:"ok"}};
  if (kind==="Pool.space") return {tag:"Measured",value:{depot:"Aare",crates:48,revision:"S"}};
  if (kind==="Pool.move") return refused?{tag:"Stale"}:{tag:"Moved",value:{move:q.load,reference:"receipt"}};
  throw Error(kind);
}

async function resume(program,dir,history,{path,data},mode,original) {
  const {machine,watch,inspect,snapshot}=observer(program,"job");
  const view=Object.entries(program.bindings).find(([k])=>k.endsWith("Views"))[1].v1;
  const start=inspect(data);
  assert.equal(start.terminal,false);
  assert.deepEqual(start.value,view(history.after));
  assert.ok(data.work.every(r=>r.status!=="Dispatched"));
  const dbPath=join(mkdtempSync(join(dir,"resume-")),"worker.sqlite");
  assert.ok(!existsSync(path+"-wal") || !statSync(path+"-wal").size);
  copyFileSync(path,dbPath);
  assert.deepEqual(readFileSync(path),readFileSync(dbPath));
  const trace=[],actions=[],calls=[];
  let now=history.clock;
  const store=new SqliteGammaStore({dbPath,bootId:"resume",nowMs:()=>now,onTrace:x=>trace.push(x)});
  watch(store);
  const runner=createRunner(machine,store,{execEmit:assert.fail,async execSend(c) {
    const answer=reply(c,mode,original);
    calls.push({command:structuredClone(c),now,answer,view:view(runner.getState("job").state)});
    return answer;
  }});
  const dispatch=input=>{
    actions.push({input,now});
    assert.equal(runner.dispatch("job",input).accepted,true);
  };
  const pump=async()=>{
    actions.push({pump:true,now});
    await runner.pump("job");
  };
  const printing=history.input.kind.startsWith("Press.quote.");
  try {
    assert.deepEqual(runner.getState("job").state,history.after);
    const wake=runner.wake("job");
    actions.push({wake,now});
    if (mode==="cancel") dispatch({kind:printing?"Withdraw":"Cancel"});
    else if (printing) {
      assert.equal(wake.kind,"DueAt");
      now=wake.dueAtMs;
      await pump();
    } else if (history.input.kind==="Directory.locate::Assigned") {
      dispatch({kind:"Scan",payload:{bay:"32"}});
      await pump();
    } else {
      assert.equal(history.input.kind,"Pool.stock::Counted");
      await pump();
      dispatch({kind:"Scan",payload:{destination:"Aare",units:42}});
      await pump();
    }
  } finally {store.close();}
  const suffix=snapshot(dbPath);
  const end=inspect({...suffix,handed:data.handed.concat(suffix.handed),delivered:data.delivered.concat(suffix.delivered)});
  assert.equal(end.terminal,true);
  assert.deepEqual(suffix.handed,calls.map(({command,now})=>({command,now,boot:"resume"})));
  assert.deepEqual(suffix.delivered.map(d=>d.input),calls.map(({command:c,answer:a})=>({
    kind:c.kind+"::"+a.tag,payload:a.value,attemptId:c.attemptId,claimGen:c.claimGen
  })));
  const states=trace.map(t=>{
    assert.deepEqual([t.instanceId,t.phase,t.deferred],["job","Step",false]);
    return t.stateValue===undefined?{tag:t.stateTag}:{tag:t.stateTag,value:t.stateValue};
  });
  assert.deepEqual(states.at(-1),JSON.parse(suffix.states[0].state_json));
  assert.deepEqual(view(states.at(-1)),end.value);
  const writes=calls.filter(c=>!c.command.readonly);
  assert.ok(writes.length<=1);
  if (writes.length) assert.equal(writes[0],calls.at(-1));
  const count=states.length-writes.length;
  assert.ok(count>0);
  if (writes.length) assert.deepEqual(writes[0].view,view(states[count-1]));
  return {initial:start.value,actions,reads:calls.filter(c=>c.command.readonly),write:writes[0],
    common:trace.slice(0,count).map(t=>[t.eventKind,t.nowMs]),views:states.slice(0,count).map(view),
    final:end.value,states};
}

function compare(a,b,mode) {
  assert.deepEqual(a.initial,b.initial);
  assert.deepEqual(a.actions,b.actions);
  assert.deepEqual(a.reads,b.reads);
  assert.deepEqual(a.common,b.common);
  const x=a.write,y=b.write;
  let handoff="none";
  if (x && y) {
    const {payload:p,...left}=x.command,{payload:q,...right}=y.command;
    assert.deepEqual([left,x.now],[right,y.now]);
    if (mode==="accept" && x.command.kind==="Locker.release") assert.notDeepEqual(x.answer,y.answer);
    else assert.deepEqual(x.answer,y.answer);
    handoff=same(p,q)?"same":"payload";
  } else if (x || y) handoff=x?"baseOnly":"alteredOnly";
  return {handoff,before:!same(a.views,b.views),terminal:!same(a.final,b.final),merged:same(a.states[0],b.states[0])};
}

// Locate the sole changed scalar in these paired records. Seeing both
// changed values recur distinguishes this path from an unchanged field
// that happened to equal the first value (e.g. copies and cents are 100).
function change(a,b,path=[]) {
  assert.notDeepEqual(a,b);
  if (a===null || typeof a!=="object") return {path:path.join("."),values:[a,b]};
  assert.deepEqual(Object.keys(a),Object.keys(b));
  const keys=Object.keys(a).filter(k=>!same(a[k],b[k]));
  assert.equal(keys.length,1);
  const [k]=keys;
  return change(a[k],b[k],[...path,k]);
}

function controls(a,b) {
  for (const change of [
    x=>x.initial=null,x=>x.actions.at(-1).now++,x=>x.actions.push({extra:true}),
    x=>x.common[0][0]="Other",x=>x.common[0][1]++,x=>x.reads.push({extra:true}),
    ...(!a.write || !b.write?[]:[
      x=>x.write.command.claimGen++,x=>x.write.command.attemptId++,x=>x.write.now++,
      x=>x.write.command.kind="Other.call",x=>x.write.answer.tag="Other",
    ]),
  ]) {
    const wrong=structuredClone(b);
    change(wrong);
    assert.throws(()=>compare(a,wrong,"refuse"),assert.AssertionError);
  }
}

export async function followEcho(program,{base,altered,field},stores,dir) {
  const x=stores.get(base),y=stores.get(altered);
  assert.deepEqual(x.effects,y.effects);
  assert.deepEqual(x.data.work,y.data.work);
  // PrintDesk also completed a sibling read before the database closed.
  // Require identical accepted messages on both sides except our chosen one.
  const inputs=(data,chosen)=>data.delivered.map(d=>same(d.input,chosen)?{...d,input:null}:d);
  assert.deepEqual(inputs(x.data,base.input),inputs(y.data,altered.input));
  const run=(h,mode)=>resume(program,dir,h,stores.get(h),mode,base.input.payload);
  const changed=change(base.input.payload,altered.input.payload);
  assert.equal(changed.path,field);
  assert.equal(changed.values[0],field.split(".").reduce((v,k)=>v[k],base.claim.payload));
  const result={event:base.input.kind,field,values:changed.values};
  const modes=["accept","refuse","cancel"];
  if (base.input.kind==="Directory.locate::Assigned") modes.push("fixed");
  for (const mode of modes) {
    const a=await run(base,mode),b=await run(altered,mode);
    result[mode]=compare(a,b,mode);
    if (mode==="accept") {
      assert.deepEqual(a,await run(base,mode));
      result.detail={initial:a.initial,steps:a.common,views:[a.views,b.views],operation:a.write?.command.kind,
        commands:[a.write?.command.payload,b.write?.command.payload],terminal:[a.final,b.final]};
      if (result.accept.handoff==="payload") {
        const sent=change(...result.detail.commands);
        assert.deepEqual(sent.values,changed.values);
        result.observedAt=sent.path;
      }
    } else if (mode==="refuse") {
      controls(a,b);
      assert.deepEqual(result.refuse,{...result.accept,terminal:false});
    } else if (mode==="cancel") {
      assert.deepEqual(result.cancel,{handoff:"none",before:false,terminal:false,merged:true});
    } else {
      assert.deepEqual(result.fixed,{...result.accept,terminal:true});
      result.fixedTerminal=[a.final,b.final];
    }
  }
  return result;
}

export function continuationCounts(cases) {
  const count=predicate=>cases.filter(predicate).length;
  assert.equal(new Set(cases.map(c=>[c.id,c.event,c.field].join("/"))).size,cases.length);
  const handoff=kind=>count(x=>x.accept.handoff===kind);
  const totals={pairs:cases.length,programs:new Set(cases.map(c=>c.id)).size,
    baseOnly:handoff("baseOnly"),payload:handoff("payload"),same:handoff("same"),none:handoff("none"),
    changedViewBeforeAnswer:count(c=>c.accept.before),mergedNextStep:count(c=>c.accept.merged),
    changedTerminal:count(c=>c.accept.terminal),changedRefusalTerminal:count(c=>c.refuse.terminal),
    changedCancellationTerminal:count(c=>c.cancel.terminal),changedFixedReceipt:count(c=>c.fixed?.terminal)};
  assert.deepEqual(totals,{pairs:140,programs:25,baseOnly:127,payload:3,same:1,none:9,changedViewBeforeAnswer:127,
    mergedNextStep:10,changedTerminal:127,changedRefusalTerminal:0,changedCancellationTerminal:0,changedFixedReceipt:1});
  for (const {accept:a} of cases) {
    assert.equal(a.before,a.handoff==="baseOnly");
    assert.equal(a.terminal,a.before);
    assert.equal(a.merged,a.handoff==="same" || a.handoff==="none");
  }
  return totals;
}

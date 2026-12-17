import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkOriginal} from "../../compiler/bin/model/outgoing-recovery.mjs";
import {fifoCrashes,recoverFifo} from "../../compiler/bin/model/recovery-fifo.mjs";
import {bounds,copyImage,crash,experiment} from "../../compiler/bin/model/recovery-search.mjs";
import {load} from "../../compiler/bin/model/recovery.mjs";
import {gamma} from "./choice-cases.mjs";

const transfer=resolve(import.meta.dirname,"../exp12-transfer/original.gamma");
const meter=resolve(import.meta.dirname,"../exp10-cue-meter/original.gamma");

async function interrupted(file) {
  const report={};
  await experiment(gamma,file,report);
  const pairs=report.cases.filter(c=>c.fromFifo!==undefined);
  assert.ok(pairs.length && report.crashes<=bounds.crashes);
  return pairs.map(c=>{
    checkOriginal(report,c);
    const start=report.discovery.bufferedReads[c.fromFifo];
    const other=structuredClone(c);
    other.args={};
    assert.throws(()=>checkOriginal(report,other),/original buffered/);
    const swapped=structuredClone(c), [a,b]=swapped.prefix.filter(t=>t.input);
    [b.input,a.input]=[a.input,b.input];
    assert.throws(()=>checkOriginal(report,swapped),/original buffered/);
    assert.equal(c.saved.buffered,2);
    assert.equal(c.interrupted.claimGen,1);
    assert.equal(c.saved.work[0].status,"Dispatched");
    const [stale]=c.recovery.checks;
    assert.equal(stale.activeGeneration,2);
    const [same,changed]=c.recovery.outcomes;
    assert.equal(same.fifo.sameAnswer,true);
    assert.equal(changed.fifo.sameAnswer,false);
    const queue=start.earlier.map(({eventId,...event})=>event);
    const original={...stale.event,claimGen:2};
    assert.deepEqual(same.fifo.order[0].input,original);
    assert.notDeepEqual(changed.fifo.order[0].input,original);
    assert.deepEqual(same.fifo.order.slice(1).map(d=>d.input),queue);
    assert.deepEqual(same.fifo.inbox,[]);
    assert.equal(changed.fifo.order.length,1);
    assert.deepEqual(changed.fifo.inbox,queue);
    assert.deepEqual(changed.fifo.alarms,[]);
    assert.deepEqual(changed.fifo.outbox.map(q=>[q.claimGen,q.status]),[[2,"Settled"]]);
    return {queue,same,changed,start:c.args};
  });
}

test("an abandoned read keeps both scans, even when the replacement answer ends replay",async ()=>{
  const pairs=await interrupted(transfer);
  assert.equal(pairs.length,2);
  for (const {same,changed,queue,start} of pairs) {
    const {job,dock,van,target}=start;
    const accepted=queue.some(x=>x.payload.dock===dock && x.payload.van===van);
    const {ready,floor,revision,spaces}=same.trace[0].reply.value;
    const order={job,dock,van,revision,bikes:Math.min(ready-floor,spaces,target)};
    assert.ok(order.bikes>0);
    assert.deepEqual(same.state,accepted?{tag:"Reserving",value:order}:
      {tag:"Scanning",value:{order,deadline:90000}});
    assert.deepEqual(same.fifo.alarms.map(t=>[t.name,t.due,t.status]),
      [["WindowClosed",90000,accepted?"Cancelled":"Active"]]);
    assert.deepEqual(same.fifo.outbox.slice(1).map(q=>[q.kind,q.status,q.payload,q.safeUntilMs]),
      accepted?[["Fleet.hold","Pending",{order},90000]]:[]);
    assert.equal(changed.state.tag,"Finished");
    if (accepted) assert.equal(changed.state.value.status,"No capacity");
  }
});

test("the two orders of a seek and jog reach different cursors on a cold SQLite image",async ()=>{
  const frames={};
  for (const {same,changed,queue} of await interrupted(meter)) {
    const length=same.trace[0].reply.value;
    let frame=0;
    for (const {kind,payload} of queue) frame=Math.min(length,Math.max(0,kind==="Seek"?payload.frame:frame+payload.by));
    assert.deepEqual(same.state,{tag:"Editing",value:{frame,length}});
    assert.deepEqual(same.fifo.alarms.map(t=>[t.id,t.due,t.status]),
      [[1,300,"Cancelled"],[2,300,"Cancelled"],[3,300,"Active"]]);
    assert.equal(changed.state.tag,"BadAudio");
    frames[queue.map(q=>q.kind).join()]=frame;
  }
  assert.equal(Object.keys(frames).length,4);
  assert.notEqual(frames["Seek,Jog"],frames["Jog,Seek"]);
});

test("reordering two inert inputs or discarding a retired alarm fails the cold comparison",async t=>{
  const p=await load(gamma,transfer),cases=[];
  const groups=await fifoCrashes(gamma,transfer,p,cases,bounds,new Set());
  const proto=SqliteGammaStore.prototype;
  for (const [state,method,expected] of [
    ["Scanning","takeDeferredInTx",/changed a caller/],["Reserving","dispatchEvent",/alarms or requests/],
  ]) {
    const index=groups.findIndex(g=>g[0].trial.state.tag===state);
    const dir=mkdtempSync(join(tmpdir(),"gamma-buffered-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const restart=crash(gamma,transfer,p,dir,cases[index]), original=proto[method];
    let changed=0;
    const patch=t.mock.method(proto,method,function(...args) {
      const result=original.apply(this,args);
      if (this.bootId==="second" && method==="takeDeferredInTx" && result.length===2) {
        result.reverse();
        changed++;
      }
      if (this.bootId==="second" && method==="dispatchEvent" && args[2].claimGen===2)
        changed+=this.db.prepare("DELETE FROM timers WHERE status='Cancelled'").run().changes;
      return result;
    });
    await assert.rejects(recoverFifo(p,dir,restart,groups[index],copyImage),expected);
    patch.mock.restore();
    assert.equal(changed,1);
  }
});

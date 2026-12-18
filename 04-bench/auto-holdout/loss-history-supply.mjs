// Independently check both the worker and recipient files. Public error
// words can also be valid transfer identifiers or receipt references.
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {play} from "./supply/sqlite.mjs";
import {controls,observer} from "./loss-history-store.mjs";

const words=["invalid order","cancelled","stock unavailable","wrong stock report","space unavailable",
  "wrong space report","too few crates","expired","stock changed"];

export async function runSupply({program,dir,operation,details,open,matched,record}) {
  assert.equal(open.length,13);
  assert.equal(details.length,1);
  const [rule]=details;
  assert.ok(rule.proved);
  assert.equal(operation,"Pool.move");
  assert.equal(rule.operation,operation);
  assert.deepEqual(rule.when,{view:"v1",path:["phase"],literal:"stopped"});
  assert.deepEqual(rule.then,{view:"v1",path:["detail"],literal:"stock changed"});
  const via=new Set(),examples=[];
  async function history(kind,transfer,reference,options={},dropped=false) {
    const path=mkdtempSync(join(dir,"try-"));
    // Same revision names let even a wrong revision selection pass here.
    // Public words, transfer IDs and receipt references vary independently.
    const input={args:{transfer,order:{origin:"Rigi",destination:"Aare",minimum:12,maximum:48}},
      stock:{depot:"Rigi",crates:64,revision:"V"},space:{depot:"Aare",crates:48,revision:"V"},
      reference,lose:dropped?"disconnect":"timeout",...options};
    const steps=[{op:"create"},{op:"pump"},{op:"pump"},{op:"scan",at:1000,destination:"Aare",units:48},
      {op:dropped?"disconnect":"pump"},{op:"restart"},{op:"pump"}];
    const obs=observer(program,"desk-17");
    const observed={...program.bindings,createRelocate(cfg) {
      obs.watch(cfg.db);
      return program.bindings.createRelocate(cfg);
    }};
    const trace=await Array.fromAsync(play(observed,input,steps,path));
    const calls=trace.flatMap(s=>s.calls.map(([op])=>op));
    const loss=dropped?"UncertainCrash":"TimedOut";
    const data=obs.snapshot(join(path,"desk.sqlite"));
    const result=obs.inspect(data,operation,loss);
    assert.deepEqual(trace.at(-1).status,result.value);
    assert.deepEqual(calls.slice(0,3),["stock","space","move"]);
    assert.ok(calls.length===4&&calls[3]==="receipt" || dropped&&calls.length===3);
    assert.deepEqual(data.handed.map(x=>[x.command.kind,x.command.payload]),
      trace.flatMap(s=>s.calls.map(([op,q])=>["Pool."+op,q])));
    const db=new DatabaseSync(join(path,"pool.sqlite"),{readOnly:true});
    try {
      const [r,...others]=db.prepare("SELECT * FROM transfers").all();
      assert.equal(others.length,0);
      assert.deepEqual([r.id,r.reference],[transfer,reference]);
      assert.deepEqual(JSON.parse(r.body),data.handed[2].command.payload.load);
      assert.equal(JSON.parse(r.body).units,48);
      assert.equal(r.result,options.stale?"Refused":options.late?"Pending":"Moved");
      if (result.value.phase==="stopped") {
        assert.ok(result.terminal);
        assert.equal(result.value.detail,"stock changed");
        const event=result.events.at(-1);
        assert.equal(event,calls.length===3?"Pool.move::UncertainCrash":"Pool.receipt::"+r.result);
        via.add(event);
      }
    } finally {db.close();}
    if (result.terminal) controls(obs,data,operation,loss);
    else assert.ok(options.late && result.value.phase==="waiting");
    record(result,kind);
    examples.push({kind,transfer,reference,...result});
    return result.value;
  }

  // A valid receipt may have any nonempty reference. One release shows
  // the transfer identifier instead. Keep the two strings distinct.
  let idShown=false;
  for (const word of words) {
    if (!idShown) {
      const v=await history("reference","request",word);
      assert.equal(v.phase,"moved");
      if (v.detail===word) continue;
      assert.equal(v.detail,"request");
      idShown=true;
    }
    assert.deepEqual(await history("identifier",word,"receipt"),{phase:"moved",units:48,detail:word});
  }
  const blank=await history("emptyReference","request","");
  if (blank.phase!=="review") {
    assert.equal(blank.phase,"moved");
    assert.equal((await history("wrongTransfer","request","receipt",{corrupt:{transfer:"other"}})).phase,"review");
  }
  assert.equal((await history("refusal","red","receipt",{stale:true})).phase,"stopped");
  assert.equal(matched.size,13);

  // These challenges cannot fill missing scalar answers. Exercise each
  // error word again under review with a deliberately misfiled receipt.
  for (const word of words)
    assert.deepEqual(await history("misfiled",word,"receipt",{corrupt:{transfer:"other"}}),
      {phase:"review",detail:word,units:48});
  await history("restart","blue","receipt",{stale:true},true);
  await history("pending","orange","receipt",{late:true});
  assert.deepEqual(via,new Set(rule.events.filter(e=>!e.excluded).map(e=>e.event)));
  return examples;
}

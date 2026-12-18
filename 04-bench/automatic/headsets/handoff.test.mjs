import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {fixture,gamma} from "../choice-cases.mjs";
import {desk} from "./cases.mjs";
import {device,instance,interrupted,location} from "./handoff.mjs";

const tables=["consumed_events","deferred_inbox","envelopes","machine_owners","outbox","runtime_requirements","timers"];
function rows(file) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const actual=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    assert.deepEqual(actual.map(t=>t.name),tables);
    return Object.fromEntries(tables.map(t=>[t,db.prepare("SELECT * FROM "+t+" ORDER BY rowid").all()]));
  } finally {db.close();}
}

test("the locker count can differ with identical desk rows before and after recovery",async t=>{
  const {dir,file}=fixture(t,desk);
  const code=join(dir,"desk.ts");
  execFileSync(gamma,["build",file,code,"--local"],{stdio:"pipe"});
  const client=pathToFileURL(code).href;
  const {deskMachine,deskViews}=await import(client);
  for (const mode of ["lost","timeout","receipt"]) {
    const trials=[];
    for (const cut of ["before","after"]) {
      const work=join(dir,mode+"-"+cut);
      mkdirSync(work);
      const child=spawnSync(process.execPath,[join(import.meta.dirname,"handoff.mjs"),work,client,mode,cut],
        {timeout:30000,encoding:"utf8"});
      assert.equal(child.status,mode==="lost"?interrupted:0,child.stderr);
      const before=rows(location(work));
      const abandoned=mode==="lost";
      assert.equal(before.outbox.length,1);
      assert.equal(before.outbox[0].status,abandoned?"Dispatched":"Settled");
      if (abandoned) {
        assert.equal(before.deferred_inbox.length,1);
        assert.deepEqual(JSON.parse(before.envelopes[0].state_json),{tag:"Dispensing",value:{free:4,reserved:6}});
      }
      const store=new SqliteGammaStore({dbPath:location(work),bootId:"second",nowMs:()=>60100});
      try {
        const runner=createRunner(deskMachine,store,{execEmit:assert.fail,execSend:assert.fail});
        const result=await runner.pumpUntilQuiescent(instance);
        assert.equal(result.abandonedRecovered,Number(abandoned));
        assert.equal(result.intentsDispatched,0);
        const {state}=runner.getState(instance);
        assert.deepEqual(state,mode==="receipt"?{tag:"Closed",value:8}:{tag:"Audit"});
        assert.deepEqual(deskViews.v1(state).available,mode==="receipt"?{tag:"Some",value:8}:{tag:"None"});
      } finally {store.close();}
      const after=rows(location(work));
      assert.equal(after.outbox[0].status,"Settled");
      const rack=new DatabaseSync(device(work),{readOnly:true});
      try {
        assert.equal(rack.prepare("SELECT n FROM rack").get().n,cut==="before"?10:8);
      } finally {rack.close();}
      trials.push({before,after});
    }
    assert.deepEqual(trials[0],trials[1],mode);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import {SqliteGammaStore} from "../../../runtime/src/index.ts";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {versions} from "./edits.mjs";
import {trial} from "./trial.mjs";

test("the depot can see different work behind the same school notice",async t=>{
  // For each version, count mismatched runs and the four observations.
  // Last column counts mistakes hidden by a fully matching screen.
  const expected={
    base:[0,0,0,0,0,0],
    original:[10,10,7,6,6,4],
    capacity:[10,10,7,7,7,3],
    oldFit:[3,3,2,2,2,1],
    newEcho:[12,11,10,9,7,3],
    partial:[2,0,0,2,2,0],
    reversed:[0,0,0,0,0,0],
    adapter:[1,0,1,0,0,1]
  };
  const all={};
  for (const [name,source] of Object.entries({...versions,adapter:versions.base})) {
    const {dir,file}=fixture(t,source);
    const {bindings}=await compile(gamma,file);
    const runs=trial(bindings,SqliteGammaStore,dir,{fault:name==="adapter"});
    assert.equal(runs.length,name==="adapter"?1:20);
    const failed=runs.filter(r=>r.wrong.length);
    const counts=["book","reserved","message","party"].map(k=>failed.filter(r=>r.wrong.includes(k)).length);
    const hidden=failed.filter(r=>r.actual.message===r.want.message && r.actual.party===r.want.party);
    assert.deepEqual([failed.length,...counts,hidden.length],expected[name],name);
    all[name]=Object.fromEntries(runs.map(r=>[r.id,r.actual]));
  }
  assert.deepEqual(all.base,all.reversed);
  assert.deepEqual(all.base.noRoom,{book:null,reserved:null,message:"Full",party:null});
  assert.deepEqual(all.oldFit.noRoom,{book:23,reserved:null,message:"Full",party:null});
  assert.deepEqual(all.base.grew,{book:18,reserved:18,message:"Ready",party:18});
  assert.deepEqual(all.original.grew,{book:14,reserved:14,message:"Call depot",party:null});
  assert.deepEqual(all.capacity.grew,{book:20,reserved:20,message:"Call depot",party:null});
  assert.deepEqual(all.adapter.grew,{book:18,reserved:19,message:"Ready",party:18});
  assert.deepEqual(all.partial.correctedPartial,{book:15,reserved:14,message:"Ready",party:15});
  assert.deepEqual(all.newEcho.wrongEchoMatchesNew,{book:15,reserved:15,message:"Ready",party:15});
});

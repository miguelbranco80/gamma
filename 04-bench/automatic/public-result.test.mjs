import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { program, session } from "../../compiler/bin/model/upgrade-store.mjs";
import { terminal } from "../../compiler/bin/model/write-observer.mjs";
import { fixture, gamma } from "./choice-cases.mjs";

const machine = `module ReturnDesk
version 1
event { Confirm }
states v1 { Waiting terminal Returned(String) }
machine ReturnDesk {
  init() => enter Waiting
  state Waiting { on Confirm => enter Returned("blue") }
}

view v1 -> String {
  Waiting => "waiting"
  Returned(note) => "done"
}`;
const task = `module ReturnDesk
version 1
external Desk { send readonly count(timeout: Duration) -> Ready | TimedOut }
task ReturnDesk() -> String uses Desk {
  let note: String = await Desk.count(timeout: 1s) as Waiting {
    Ready => resume "blue"
    TimedOut => return "grey"
  }
  return note
}
view v1 -> String {
  Waiting => "waiting"
  Returned(note) => "done"
}`;
const raw = machine.slice(0,machine.indexOf("view v1"));
const shown = machine.replace('=> "done"', '=> note');

test("the declared result distinguishes a task, a terminal tag and a private note",async t=>{
  for (const [source,isTask,visible] of [[machine,false,false],[raw,false,true],[shown,false,false],[task,true,true]]) {
    const {dir,file} = fixture(t,source);
    const p = await program(gamma,file);
    assert.equal(p.machine.source.task===true,isTask);
    const start = {init:{},atMs:0};
    const input = {atMs:0,event:{kind:"Confirm"}};
    const reply = {atMs:0,event:{kind:"Desk.count::Ready",attemptId:1,claimGen:1}};
    const first = advance(p,undefined,start);
    const last = advance(p,first.frame,isTask ? reply : input);
    const store = session(p,join(dir,"state.sqlite"),undefined,new Set());
    try {
      await store.apply(start);
      await store.apply(isTask ? {atMs:0,replies:[{tag:"Ready"}]} : input);
      const state = store.privateState().state;
      assert.deepEqual(state,{tag:"Returned",value:"blue"});
      for (const observation of [last.observation,store.snapshot(p.info.views),terminal(p,state)]) {
        assert.deepEqual(observation.views,source===raw ? {} : {v1:source===shown ? "blue" : "done"});
        assert.deepEqual(observation.result,visible ? state : undefined);
      }
    } finally { store.close(); }
  }
});

test("a terminal named Returned cannot manufacture a caller-visible difference",t=>{
  for (const [source,difference] of [[machine,null],[raw,"result.value"],[shown,"views.v1"],[task,"result.value"]]) {
    const old = fixture(t,source), next = fixture(t,source.replace('"blue"','"red"'));
    const result = spawnSync(gamma,["review",old.file,next.file],{encoding:"utf8"});
    if (difference) {
      assert.equal(result.status,1,result.stdout+result.stderr);
      assert.match(result.stdout,/^CHANGED /);
      assert(result.stdout.includes(difference+' "blue" → "red"'),result.stdout);
    } else {
      assert.match(result.stdout,/^(UNVERIFIED|PRESERVED) /,result.stdout+result.stderr);
      assert.doesNotMatch(result.stdout,/result\.value|"blue"|"red"/);
    }
  }
});

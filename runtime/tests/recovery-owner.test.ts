import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import {
  createManagedMachine, openTaskService, RecoveryOwnerError, SqliteGammaStore,
  type MachineClientOptions, type MachineDefinition,
} from "../src/index.ts";

function path(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(),"gamma-lock-"));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return join(dir,"worker.sqlite");
}
function open(dbPath: string, exclusiveRecovery?: boolean) {
  return new SqliteGammaStore({dbPath,bootId:"boot",exclusiveRecovery});
}

type Job = { key: string };
type State = { tag: "Done" };
const machine: MachineDefinition<State,Job> = {
  name:"Task", version:1, terminalTags:new Set(["Done"]),
  extractContext:a=>a,
  init:()=>({nextState:{tag:"Done"},entered:true,emits:[],outboxCmds:[],cancelledAttempts:[],timers:[]}),
  step() { throw Error("Unexpected event"); },
};
const task = {
  machine, key:"key" as const, inputs:{}, views:{v1:(s:State)=>s.tag},
  create(options: MachineClientOptions<{}>) {
    return createManagedMachine(machine,options,{execEmit(){assert.fail();},async execSend(){return assert.fail();}});
  },
};

test("unmarked stores keep their previous behavior, private memory stores are independent",t=>{
  const db = path(t);
  assert.throws(()=>open(db,"yes" as unknown as boolean),/boolean exclusiveRecovery/);
  const a = open(db), b = open(db,false);
  try {
    assert.ok(!existsSync(db+".owner.sqlite"));
    a.createInstance(machine,"first",{key:"first"});
    assert.equal(b.getState("first")?.state.tag,"Done");
  } finally { a.close(); b.close(); }
  const c = open(":memory:",true), d = open(":memory:",true);
  try {
    c.createInstance(machine,"private",{key:"key"});
    assert.equal(d.getState("private"),null);
  } finally { c.close(); d.close(); }
});

test("the lock belongs to the shared store even if both clients close",async t=>{
  const db = path(t);
  const store = open(db,true);
  try {
    const a = task.create({db:store,externals:{}}), b = task.create({db:store,externals:{}});
    for (const value of [false,true]) {
      assert.throws(()=>task.create({db:store,externals:{},exclusiveRecovery:value}),/shared store/);
    }
    const alias = db+".alias";
    symlinkSync(db,alias);
    await a.close();
    b.create("one",{key:"one"});
    assert.throws(()=>open(alias,true),RecoveryOwnerError);
    await b.close();
    assert.throws(()=>task.create({db,externals:{}}),RecoveryOwnerError);
    assert.throws(()=>open(db,false),RecoveryOwnerError);
  } finally { store.close(); }

  // Omitting the option on a new connection still acquires the lock.
  const next = open(db);
  try {
    assert.equal(next.getState("one")?.state.tag,"Done");
    assert.throws(()=>open(db),RecoveryOwnerError);
  } finally { next.close(); }
});

test("ticket and ordinary clients use the same lock, including on failed startup",async t=>{
  const db = path(t);
  const a = task.create({db,externals:{},exclusiveRecovery:true});
  assert.throws(()=>openTaskService(task,{db,externals:{}}),RecoveryOwnerError);
  await a.close();
  const b = openTaskService(task,{db,externals:{}});
  assert.throws(()=>open(db,true),RecoveryOwnerError);
  await b.close();
  const failing = {...task,create(options: MachineClientOptions<{}>): never {
    assert.ok(options.db instanceof SqliteGammaStore);
    options.db.createInstance(machine,"provisional",{key:"provisional"});
    throw Error("Cannot bind client");
  }};
  assert.throws(()=>openTaskService(failing,{db,externals:{}}),/Cannot bind client/);
  const c = open(db);
  try {
    assert.equal(c.getState("provisional"),null);
    assert.throws(()=>open(db),RecoveryOwnerError);
  } finally { c.close(); }

  const fresh = path(t);
  assert.throws(()=>openTaskService(failing,{db:fresh,externals:{}}),/Cannot bind client/);
  const left = open(fresh), right = open(fresh);
  try { assert.equal(left.getState("provisional"),null); } finally { left.close(); right.close(); }
  const service = openTaskService(task,{db:fresh,externals:{}});
  try { assert.throws(()=>open(fresh),RecoveryOwnerError); } finally { await service.close(); }
});

test("failed store setup releases the sidecar, rolling back work keeps it",t=>{
  const db = path(t);
  const sql = new DatabaseSync(db);
  try {
    sql.exec("CREATE TABLE runtime_requirements(unexpected TEXT)");
    assert.throws(()=>open(db,true),/feature/);
    sql.exec("ALTER TABLE runtime_requirements RENAME TO previous");
  } finally { sql.close(); }
  const a = open(db,true);
  try {
    assert.throws(()=>a.withTransaction(()=>{
      a.createInstance(machine,"provisional",{key:"provisional"});
      throw Error("abort");
    }),/abort/);
    assert.equal(a.getState("provisional"),null);
    assert.throws(()=>open(db),RecoveryOwnerError);
  } finally { a.close(); }
});

test("a connection opened before activation cannot commit work until reopened",t=>{
  const db = path(t);
  const old = open(db);
  try {
    const owner = open(db,true);
    try {
      assert.throws(()=>old.createInstance(machine,"duplicate",{key:"duplicate"}),RecoveryOwnerError);
      assert.equal(owner.getState("duplicate"),null);
    } finally { owner.close(); }
    assert.throws(()=>old.withTransaction(()=>assert.fail()),RecoveryOwnerError);
    assert.equal(old.db.isTransaction,false);
  } finally { old.close(); }
});

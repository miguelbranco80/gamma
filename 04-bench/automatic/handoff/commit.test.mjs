// One generated client. A provider records calls in its own database
// before resolving them. No worker rollback can delete those observations.
import assert from "node:assert/strict";
import { cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { compile } from "../../../compiler/bin/model/load.mjs";

const root=resolve(import.meta.dirname,"../../..");
const compiler=join(root,"compiler/bin/gamma");
const file=join(import.meta.dirname,"browse.gamma");

function example(t,source,mutant) {
  const dir=mkdtempSync(join(tmpdir(),"browse-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let runtime;
  if (mutant) {
    const copy=join(dir,"src");
    cpSync(join(root,"runtime/src"),copy,{recursive:true});
    const runner=join(copy,"runner.ts");
    const source=readFileSync(runner,"utf8");
    const [condition,replacement]=mutant;
    assert.equal(source.split(condition).length,2);
    writeFileSync(runner,source.replace(condition,replacement));
    runtime=pathToFileURL(join(copy,"index.ts")).href;
  }
  return {dir,build:compile(compiler,source,runtime)};
}

async function exercise(t,{preview,mutant,quiet=false}) {
  const {dir,build}=example(t,file,mutant && ["if (store.db.isTransaction) throw","if (false) throw"]);
  const {bindings:{createBrowse}}=await build;
  const provider=new DatabaseSync(join(dir,"provider.sqlite"));
  provider.exec("CREATE TABLE holds(id INTEGER, generation INTEGER, cutoff INTEGER, seat TEXT)");
  const log=provider.prepare("INSERT INTO holds VALUES(?,?,?,?)");
  const client=createBrowse({
    db:join(dir,"worker.sqlite"),bootId:"one",nowMs:()=>0,
    externals:{BoxOffice:{
      peek: async()=>({tag:"Ready"}),
      hold: async({seat},ctx)=>{
        log.run(ctx.attemptId,ctx.claimGen,ctx.safeUntilMs,seat);
        return {tag:"Held"};
      },
    }},
  });
  const id="evening";
  const pump=()=>quiet ? client.runner.pumpUntilQuiescent(id) : client.runner.pump(id);
  try {
    client.create(id,{seat:"Stalls C7"});
    for (let i=0;i<5;i++) {
      let task;
      assert.throws(()=>client.store.withTransaction(()=>{
        client.reserve(id);
        task=pump();
        return task;
      }),mutant ? /callbacks must be synchronous/ : /Pump after commit/);
      await task;
      assert.equal(client.get(id).state.tag,"Choosing");
      if (preview) {
        client.preview(id);
        await pump();
      }
    }
    client.store.withTransaction(()=>client.reserve(id));
    await pump();
    const rows=client.store.db.prepare("SELECT attempt_id AS id,status FROM outbox WHERE kind='BoxOffice.hold'").all();
    assert.deepEqual(rows.map(r=>[r.id,r.status]),[[preview?6:1,"Settled"]]);
    const records=provider.prepare("SELECT * FROM holds ORDER BY rowid").all();
    assert.ok(records.every(r=>r.generation===1 && r.cutoff===12 && r.seat==="Stalls C7"));
    return records.map(r=>r.id);
  } finally { await client.close(); provider.close(); }
}

test("five rolled-back reservations reach no adapter, with or without intervening reads",async t=>{
  assert.deepEqual(await exercise(t,{preview:false}),[1]);
  assert.deepEqual(await exercise(t,{preview:true,quiet:true}),[6]);
});

test("disabling the pre-commit check restores six real provider calls for one committed reservation",async t=>{
  assert.deepEqual(await exercise(t,{mutant:true}),[1,1,1,1,1,1]);
  assert.deepEqual(await exercise(t,{mutant:true,preview:true,quiet:true}),[1,2,3,4,5,6]);
});

test("changing a single cutoff comparison lets the fourth attempt through",async t=>{
  for (const [mutation,expected] of [
    [null,[0,4,8]],
    [["sendNow >= claim.safeUntilMs","sendNow > claim.safeUntilMs"],[0,4,8,12]],
  ]) {
    const {build}=example(t,join(import.meta.dirname,"ticket.gamma"),mutation);
    const {bindings:{createTicket}}=await build;
    const handoffs=[];
    let now=0;
    const client=createTicket({
      db:":memory:",bootId:"one",nowMs:()=>now,
      externals:{BoxOffice:{hold:async()=>{ handoffs.push(now); return {tag:"Occupied"}; }}},
    });
    try {
      client.create("seat",{seat:"C7"});
      for (now=0;now<=20;now+=4) await client.runner.pump("seat");
      assert.deepEqual(handoffs,expected);
    } finally { await client.close(); }
  }
});

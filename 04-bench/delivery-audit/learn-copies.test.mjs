import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { adapters } from "../litter/adapters.mjs";
import { cases, setup } from "../wildlife/cases.mjs";
import { play } from "../wildlife/play.mjs";
import { delivery, learnCopies } from "./learn-copies.mjs";

const here = import.meta.dirname;
const read = file=>readFileSync(join(here,file),"utf8");
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-copy-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function build(dir,file) {
  const target = join(dir,"generated.ts");
  execFileSync(join(here,"../../compiler/bin/gamma"),
    ["build",join(here,file),target,"--runtime-import",import.meta.resolve("./record-runtime.mjs")]);
  return pathToFileURL(target).href;
}

async function phone(t) {
  const {createCleanup} = await import(build(directory(t),"../litter/cleanup.gamma"));
  return async ({site="Hill",date="Sunday",reply="Accepted",columns="",trigger="",edit,extra=false}={})=>{
    const dir = directory(t);
    const worker = join(dir,"worker.sqlite"), recipient = join(dir,"inbox.sqlite");
    return delivery({worker,recipient,method:"Phone.text",table:"messages"},async()=>{
      const db = new DatabaseSync(recipient);
      // None of these column names matches a request field.
      db.exec("CREATE TABLE messages(name TEXT, place TEXT, day TEXT, size INTEGER"+columns+")");
      if (trigger) db.exec("CREATE TRIGGER change AFTER INSERT ON messages BEGIN "+trigger+"; END");
      const externals = adapters({count:9,reply},db,[]);
      const client = createCleanup({db:worker,externals});
      try {
        client.create("one",{site,date,captain:"Jo"});
        if (extra) client.create("other",{site,date,captain:"Jo"});
        await client.runner.pump("one");
        client.choose("one",{narrow:true});
        await client.runner.pump("one");
        if (reply==="Accepted") assert.equal(client.get("one").state.tag,"Sent");
        edit?.(db,client.store.db);
      } finally { await client.close(); db.close(); }
    });
  };
}

test("a previously observed copy detects a silent permutation across unrelated names",async t=>{
  const run = await phone(t);
  const trigger = "UPDATE messages SET place=NEW.day, day=NEW.place";
  // A textual "5" must stay distinct from the numeric team count of 5.
  assert.equal(learnCopies([await run({site:"5"})]).pairs.site,"place");
  const shared = await run({date:"Hill"});
  assert.equal(learnCopies([shared]).status,"inconclusive");
  const plan = learnCopies([shared,await run()]);
  assert.deepEqual(plan.pairs,{to:"name",site:"place",date:"day",teams:"size"});
  const changed = await run({trigger});
  assert.deepEqual(plan.compare(changed).different,["site","date"]);
  assert.equal(plan.compare(structuredClone(changed)).status,"inconclusive");
  assert.equal(plan.compare({...changed,status:"equal"}).status,"inconclusive");
  // No changed observation if the two strings happen to agree this time.
  assert.equal(plan.compare(await run({trigger,date:"Hill"})).status,"equal");
  // Training on the changed release instead gives the opposite association.
  assert.equal(learnCopies([changed]).pairs.site,"day");
  assert.equal(learnCopies([await run({columns:", echo TEXT GENERATED ALWAYS AS (name)"})]).status,"inconclusive");
  assert.equal(learnCopies([await run({trigger:"UPDATE messages SET size=size+1"})]).status,"inconclusive");
});

test("a constant can look like a copy until a reference value changes",async t=>{
  const run = await phone(t);
  const plan = learnCopies([await run(),await run({date:"Tuesday"})]);
  assert.deepEqual(plan.fixed,["to","site","teams"]);
  const trigger = "UPDATE messages SET place='Hill'";
  assert.equal(plan.compare(await run({trigger})).status,"equal");
  assert.deepEqual(plan.compare(await run({trigger,site:"Island"})).different,["site"]);
});

test("row count is visible even if the adapter always reports success",async t=>{
  const run = await phone(t);
  const plan = learnCopies([await run()]);
  for (const extra of [0,1]) {
    const trigger = "INSERT INTO messages VALUES(NEW.name,NEW.place,NEW.day,NEW.size+"+extra+")";
    const observed = plan.compare(await run({trigger}));
    assert.equal(observed.status,"multiple");
    assert.deepEqual([observed.requests,observed.sends,observed.rows],[1,1,2]);
    assert.deepEqual(observed.different,extra ? ["teams"] : []);
  }
  const dropped = plan.compare(await run({trigger:"DELETE FROM messages"}));
  assert.deepEqual([dropped.status,dropped.sends,dropped.rows],["no row",1,0]);
  assert.equal(plan.compare(await run({reply:"Refused"})).status,"no row");
  assert.equal(plan.compare(await run({reply:"Late"})).status,"equal");
});

test("keep uncertain observations open and expose the isolation assumption",async t=>{
  const run = await phone(t), plan = learnCopies([await run()]);
  for (const options of [
    {extra:true},
    {edit:db=>db.exec("DROP TABLE messages")},
    {edit:db=>db.exec("ALTER TABLE messages RENAME COLUMN day TO month")},
    {edit:(_,db)=>db.exec("UPDATE outbox SET claim_gen=2 WHERE kind='Phone.text'")},
    {edit:(_,db)=>db.exec("UPDATE outbox SET payload_json='{}' WHERE kind='Phone.text'")},
  ]) assert.equal(plan.compare(await run(options)).status,"inconclusive");
  // Deliberately violate the premise. An unrelated writer can forge apparent
  // agreement. This observation alone cannot establish who inserted the row.
  const other = await run({reply:"Refused",edit:db=>db.exec("INSERT INTO messages VALUES('Jo','Hill','Sunday',5)")});
  assert.equal(plan.compare(other).status,"equal");
});

test("the real camera records the wrong episode even when the child exits before replying",async t=>{
  async function record(changed,scenario="worker dies after exposure") {
    const dir = directory(t), path = join(dir,"run");
    mkdirSync(path);
    build(dir,"../wildlife/crossing.gamma");
    const host = read("../wildlife/host.mjs");
    const [,from,to] = JSON.parse(read("../wildlife/edits.json")).r5ac1216e;
    writeFileSync(join(dir,"host.mjs"),changed ? host.replace(from,to) : host);
    const worker = join(path,"desk.sqlite"), recipient = join(path,"camera.sqlite");
    const [,steps] = cases.find(([name])=>name===scenario);
    return delivery({worker,recipient,method:"Camera.take",table:"log"},async()=>{
      const {views} = await play(path,steps.map(([at,action])=>[at,action]));
      assert.equal(views.at(-1),steps.at(-1)[2]);
    });
  }
  const single = await record(false,"first survives restart");
  // One frame and one successful save are both 1.
  assert.match(learnCopies([single]).reason,/ambiguous copy for shot\.frames/);
  const plan = learnCopies([single,await record(false)]);
  assert.deepEqual(plan.fixed,["shot.station","shot.episode"]);
  const result = plan.compare(await record(true));
  assert.deepEqual([result.status,result.sends,result.rows,result.different],["different",1,1,["shot.episode"]]);
});

test("a fixed camera episode survives every original run until the input changes",async t=>{
  function release(host,episode=setup.episode) {
    const dir = directory(t);
    build(dir,"../wildlife/crossing.gamma");
    writeFileSync(join(dir,"host.mjs"),host);
    // Give an unchanged copy of the real camera runner its own input.
    writeFileSync(join(dir,"play.mjs"),read("../wildlife/play.mjs"));
    writeFileSync(join(dir,"cases.mjs"),"export const setup = "+JSON.stringify({...setup,episode}));
    return async ([,steps])=>{
      const {play} = await import(pathToFileURL(join(dir,"play.mjs")));
      const path = mkdtempSync(join(dir,"run-"));
      const worker = join(path,"desk.sqlite"), recipient = join(path,"camera.sqlite");
      return delivery({worker,recipient,method:"Camera.take",table:"log"},
        ()=>play(path,steps.map(([at,action])=>[at,action])));
    };
  }
  const host = read("../wildlife/host.mjs");
  const fixed = host.replace("episode: shot.episode",'episode: "autumn-17"');
  const reference = release(host), candidate = release(fixed);
  const plan = learnCopies(await Array.fromAsync(cases,reference));
  assert.deepEqual(plan.fixed,["shot.station","shot.episode"]);
  const observed = await Array.fromAsync(cases,async c=>plan.compare(await candidate(c)).status);
  assert.equal(observed.filter(s=>s==="equal").length,10);
  assert.equal(observed.filter(s=>s==="no call").length,7);
  const run = cases.find(([name])=>name==="east first");
  const original = release(host,"winter-18"), hardcoded = release(fixed,"winter-18");
  assert.equal(plan.compare(await original(run)).status,"equal");
  assert.deepEqual(plan.compare(await hardcoded(run)).different,["shot.episode"]);
});

test("payment ledger and worker survive separate processes without an answer to the first call",async t=>{
  async function pay() {
    const dir = directory(t);
    build(dir,"../exp2-payout/intro/payout.gamma");
    const worker = join(dir,"worker.sqlite"), recipient = join(dir,"bank.sqlite");
    return delivery({worker,recipient,table:"ledger",method:"Bank.pay"},async()=>{
      for (const [stage,status] of [["first",42],["again",0]]) {
        const proc = spawnSync(process.execPath,[join(here,"../exp2-payout/intro/guarded.mjs"),stage],
          {cwd:dir,encoding:"utf8",timeout:20000});
        assert.ifError(proc.error);
        assert.equal(proc.status,status,proc.stderr);
      }
    });
  }
  const plan = learnCopies([await pay()]);
  assert.deepEqual(plan.pairs,{id:"id",cents:"cents"});
  assert.equal(plan.compare(await pay()).status,"equal");
});

test("use a fresh recording and discard it even when a test fails",async t=>{
  const dir = directory(t);
  const worker = join(dir,"worker.sqlite"), recipient = join(dir,"inbox.sqlite");
  const {createCleanup} = await import(build(dir,"../litter/cleanup.gamma"));
  assert.throws(()=>createCleanup({db:worker,externals:{}}),{code:"ENOENT"});
  const config = {worker,recipient,table:"messages",method:"Phone.text"};
  await assert.rejects(delivery(config,async()=>{ throw Error("interrupted"); }),/interrupted/);
  assert.equal(existsSync(worker+".calls"),false);
  assert.equal((await delivery(config,async()=>{})).status,"inconclusive");
  writeFileSync(recipient,"prior");
  await assert.rejects(delivery(config,assert.fail),/fresh test files/);
  assert.equal(readFileSync(recipient,"utf8"),"prior");
});

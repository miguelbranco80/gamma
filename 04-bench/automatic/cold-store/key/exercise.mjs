// Do not derive expected quantities from the generated program or its database.
// Run this file directly to leave real in-flight calls behind on process exit.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {createRunner,SqliteGammaStore} from "../../../../runtime/src/index.ts";
import {broken,cases,names,failures} from "./casebook.mjs";

export const interruptions=["before","between","after","booked"];
export const interrupted=47;

function open(dir,first) {
  const store=new SqliteGammaStore({
    dbPath:join(dir,"owner.db"),bootId:first?"first":"second",nowMs:()=>first?1000:1001
  });
  const ledger=new DatabaseSync(join(dir,"recipient.db"));
  ledger.exec("CREATE TABLE IF NOT EXISTS pickups(ticket TEXT, crates INTEGER)");
  return {store,
    book:(ticket,crates)=>ledger.prepare("INSERT INTO pickups VALUES(?,?)").run(ticket,crates),
    counts:ticket=>ledger.prepare("SELECT crates FROM pickups WHERE ticket=? ORDER BY rowid").all(ticket).map(x=>x.crates),
    close(){ ledger.close();store.close(); }
  };
}

function revise(runner,id,values) {
  for (const crates of values) {
    const result=runner.dispatch(id,{kind:"Revise",payload:{crates}});
    assert.ok(result.accepted && !result.deferred);
    assert.equal(result.state.tag,"Checking");
  }
}

// Each interruption uses a single owner for the batch. Wait until each
// call reaches its adapter, then leave it unresolved as the process exits.
export async function batch(root,phase,first=false) {
  const db=open(join(root,phase),first);
  const restart=phase!=="normal";
  let jobs=0,wrong=0;
  for (const [i,name] of names.entries()) {
    const app=await import(pathToFileURL(join(root,name+".ts")));
    const seen=new Set();
    for (const [j,[requested,changes,free,expected]] of cases.entries()) {
      const ticket="farm/"+name+"/"+j,id="order/"+name+"/"+j;
      const at=phase==="before"?0:phase==="between"?1:changes.length;
      const {resolve,promise}=Promise.withResolvers();
      const calls=[];
      const runner=createRunner(app.harvestMachine,db.store,{execEmit:assert.fail,async execSend(c) {
        assert.equal(c.payload.ticket,ticket);
        calls.push(c.kind);
        if (c.kind==="Depot.space") {
          assert.equal(c.readonly,true);
          assert.equal(c.claimGen,first || !restart?1:2);
          if (first && phase!=="booked") {
            revise(runner,id,changes.slice(0,at));
            resolve();
            return new Promise(()=>{});
          }
          revise(runner,id,changes.slice(first || !restart?0:at));
          return {tag:"Room",value:free};
        }
        assert.equal(c.kind,"Haulier.collect");
        assert.equal(c.readonly,false);
        db.book(ticket,c.payload.crates);
        if (first) {
          resolve();
          return new Promise(()=>{});
        }
        return {tag:"Booked"};
      }});
      if (first || !restart) runner.create(id,{ticket,requested});
      jobs++;
      const booked=phase==="booked";
      if (first) {
        const work=runner.pumpUntilQuiescent(id,4);
        await Promise.race([promise,work.then(()=>assert.fail("Call ended before interruption"))]);
        assert.deepEqual(calls,booked?["Depot.space","Haulier.collect"]:["Depot.space"]);
        assert.deepEqual(db.counts(ticket),booked?[expected[i]]:[]);
        continue;
      }
      const firstRound=await runner.pump(id);
      assert.equal(firstRound.abandonedRecovered,restart?1:0);
      if (!booked) {
        assert.equal(runner.getState(id).state.tag,"Booking");
        // The order is closed to changes once the haulier command is queued.
        const late=runner.dispatch(id,{kind:"Revise",payload:{crates:34}});
        assert.equal(late.state.tag,"Booking");
        await runner.pumpUntilQuiescent(id,4);
      }
      assert.deepEqual(calls,booked?[]:["Depot.space","Haulier.collect"]);
      assert.equal(app.harvestViews.v1(runner.getState(id).state),
        booked?"Check with haulier":"Pickup booked");
      const counts=db.counts(ticket);
      assert.deepEqual(counts,[expected[i]],ticket);
      const defects=broken(changes.at(-1)??requested,free,counts[0]);
      for (const problem of defects) seen.add(problem);
      if (defects.length) wrong++;
    }
    if (!first) assert.deepEqual([...seen].sort(),failures[name],name);
  }
  if (first) process.exit(interrupted);
  db.close();
  return {jobs,wrong};
}

export async function controls(root) {
  const app=await import(pathToFileURL(join(root,"main.ts")));
  const {store,book,counts,close}=open(root,false);
  try {
    for (const mode of ["Full","TimedOut","stale","duplicate"]) {
      const ticket="control/"+mode;
      const runner=createRunner(app.harvestMachine,store,{execEmit:assert.fail,async execSend(c) {
        if (c.kind==="Depot.space") {
          revise(runner,mode,[4]);
          return mode==="Full" || mode==="TimedOut"?{tag:mode}:{tag:"Room",value:8};
        }
        assert.equal(c.kind,"Haulier.collect");
        assert.deepEqual(c.payload,{ticket,crates:4});
        book(ticket,mode==="stale"?11:c.payload.crates);
        if (mode==="duplicate") book(ticket,c.payload.crates);
        return {tag:"Booked"};
      }});
      runner.create(mode,{ticket,requested:11});
      await runner.pumpUntilQuiescent(mode,4);
      const expected={Full:[],TimedOut:[],stale:[11],duplicate:[4,4]}[mode];
      assert.deepEqual(counts(ticket),expected);
      assert.equal(app.harvestViews.v1(runner.getState(mode).state),expected.length?"Pickup booked":"No pickup");
    }
  } finally {close();}
}

if (import.meta.main) {
  const [root,phase]=process.argv.slice(2);
  assert.ok(interruptions.includes(phase));
  await batch(root,phase,true);
}

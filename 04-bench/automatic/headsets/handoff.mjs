// Run in a child process so the parent can open the committed desk
// and device stores after losing the first owner during a real handoff.
import assert from "node:assert/strict";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";

export const interrupted=43;
export const location=dir=>join(dir,"desk.sqlite");
export const device=dir=>join(dir,"locker.sqlite");
export const instance="window";

if (import.meta.main) {
  const [dir,client,mode,cut]=process.argv.slice(2);
  const {deskMachine}=await import(client);
  const locker=new DatabaseSync(device(dir));
  locker.exec("CREATE TABLE rack(n INTEGER NOT NULL); INSERT INTO rack VALUES (10)");
  let now=100;
  const store=new SqliteGammaStore({dbPath:location(dir),bootId:"first",nowMs:()=>now});
  const desk=createRunner(deskMachine,store,{
    execEmit:assert.fail,
    async execSend(c) {
      assert.equal(c.kind,"Locker.loan");
      assert.deepEqual(c.payload,{units:6});
      assert.equal(c.attemptId,1);
      if (cut==="after") locker.exec("UPDATE rack SET n=n-2");
      if (mode==="lost") process.exit(interrupted);
      if (mode==="timeout") {
        now+=c.timeoutMs;
        return {tag:"TimedOut"};
      }
      assert.equal(mode,"receipt");
      // A false claim before the handoff is indistinguishable locally
      // from the truthful receipt issued after it.
      return {tag:"Dispensed",value:2};
    }
  });
  desk.create(instance,{stock:10});
  assert.equal(desk.dispatch(instance,{kind:"Take",payload:{units:6},eventId:"one"}).accepted,true);
  assert.equal(desk.dispatch(instance,{kind:"Close",eventId:"two"}).deferred,true);
  await desk.pump(instance);
  store.close();
  locker.close();
}

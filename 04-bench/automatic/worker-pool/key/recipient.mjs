// One control plane, separate from Gamma. Busy leases and configured
// targets can differ. The service records even an unsafe request it vetoes.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {createRunner,SqliteGammaStore} from "../../../../runtime/src/index.ts";
import {histories} from "./histories.mjs";
import {expected,failures} from "./expected.mjs";

function controller(path) {
  const db=new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS pools(pool TEXT PRIMARY KEY, target INTEGER);
    CREATE TABLE IF NOT EXISTS attempts(pool TEXT, wanted INTEGER)`);
  return {
    init:pool=>db.prepare("INSERT INTO pools VALUES(?,42)").run(pool),
    current:pool=>db.prepare("SELECT target FROM pools WHERE pool=?").get(pool).target,
    attempts:pool=>db.prepare("SELECT wanted FROM attempts WHERE pool=?").all(pool).map(x=>x.wanted),
    set({pool,workers},busy,stale,lie=false) {
      db.prepare("INSERT INTO attempts VALUES(?,?)").run(pool,workers);
      if (workers<busy) return {tag:"Refused"};
      const installed=lie?workers+1:workers;
      assert.equal(db.prepare("UPDATE pools SET target=? WHERE pool=?").run(installed,pool).changes,1);
      return {tag:"Accepted",value:stale??workers};
    },
    close:()=>db.close()
  };
}

const bindings=(dir,name)=>import(pathToFileURL(join(dir,name+".ts")));
export const cut=49;

export async function run(dir,mode) {
  const first=mode==="initial",restart=mode==="resume";
  const root=join(dir,mode==="normal"?"normal":"interrupted");
  const store=new SqliteGammaStore({dbPath:join(root,"owner.db"),bootId:mode,nowMs:()=>restart?101:100});
  const recipient=controller(join(root,"controller.db"));
  const stats={runs:0,recovered:0,different:0,wrongTarget:0,wrongStatus:0};
  try {
    for (const name of Object.keys(failures)) {
      const {buildFarmMachine,buildFarmViews}=await bindings(dir,name);
      const seen=new Set();
      for (const [j,[requested,changes,busy,stale,ideal,status]] of histories.entries()) {
        const id=name+"-"+j,pool="ci/"+id;
        const started=Promise.withResolvers();
        let answer;
        const runner=createRunner(buildFarmMachine,store,{execEmit:assert.fail,async execSend(c) {
          assert.equal(c.payload.pool,pool);
          if (c.kind==="Controller.occupancy") {
            assert.equal(c.claimGen,restart?2:1);
            for (const workers of changes.slice(restart?1:0,first?1:undefined)) {
              const acc=runner.dispatch(id,{kind:"Retarget",payload:{workers}});
              assert.ok(acc.accepted && !acc.deferred);
              assert.equal(acc.state.tag,"Counting");
            }
            if (first) {
              started.resolve();
              return new Promise(()=>{});
            }
            return {tag:"Busy",value:busy};
          }
          assert.equal(c.kind,"Controller.resize");
          // A replacement after the read must not change this attempt's acknowledgment.
          runner.dispatch(id,{kind:"Retarget",payload:{workers:67}});
          answer=recipient.set(c.payload,busy,stale);
          return answer;
        }});
        if (!restart) {
          recipient.init(pool);
          runner.create(id,{pool,requested});
        }
        const work=runner.pumpUntilQuiescent(id,4);
        if (first) {
          await Promise.race([started.promise,work.then(()=>assert.fail("Read never started"))]);
          assert.deepEqual(recipient.attempts(pool),[]);
          continue;
        }
        stats.recovered+=(await work).abandonedRecovered;
        const [sent,view]=expected(name,j);
        const visible=buildFarmViews.v1(runner.getState(id).state);
        const target=recipient.current(pool);
        assert.deepEqual(recipient.attempts(pool),sent===null?[]:[sent],id);
        assert.equal(target,sent===null || sent<busy?42:sent,id);
        assert.equal(visible,view,id);
        stats.runs++;
        stats.different+=Number(sent!==ideal || visible!==status || target!==ideal);
        stats.wrongTarget+=Number(target!==ideal);
        stats.wrongStatus+=Number(visible!==status);
        const latest=changes.at(-1)??requested;
        if (sent===null) seen.add("queue");
        else {
          if (sent<latest) seen.add("latest");
          if (sent<busy) seen.add("busy");
          if (sent!==latest && sent!==busy) seen.add("source");
          if (answer.tag==="Accepted" && (visible==="Recorded")!==(answer.value===sent)) seen.add("receipt");
        }
      }
      if (!first) assert.deepEqual([...seen].sort(),failures[name],name);
    }
    // Leave all reads unresolved. The next process must recover the
    // actual claims and persisted corrections from this SQLite file.
    if (first) process.exit(cut);
    return stats;
  } finally {recipient.close();store.close();}
}

export async function controls(dir) {
  const {buildFarmMachine,buildFarmViews}=await bindings(dir,"base");
  const store=new SqliteGammaStore({dbPath:join(dir,"control.db"),bootId:"only",nowMs:()=>0});
  const service=controller(join(dir,"targets.db"));
  try {
    for (const pool of ["honest","lie","Offline","TimedOut"]) {
      const up=pool==="honest" || pool==="lie";
      service.init(pool);
      const r=createRunner(buildFarmMachine,store,{execEmit:assert.fail,async execSend(c) {
        if (c.kind==="Controller.occupancy") return up?{tag:"Busy",value:5}:{tag:pool};
        return service.set(c.payload,5,null,pool==="lie");
      }});
      r.create(pool,{pool,requested:24});
      await r.pumpUntilQuiescent(pool,4);
      assert.deepEqual(service.attempts(pool),up?[24]:[]);
      assert.equal(buildFarmViews.v1(r.getState(pool).state),up?"Recorded":"Stopped");
      assert.equal(service.current(pool),up?pool==="lie"?25:24:42);
    }
  } finally {service.close();store.close();}
}

if (import.meta.main) await run(process.argv[2],"initial");

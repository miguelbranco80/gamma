// Frozen before running ordinary review or the intervention proof.
// This control uses the actual runner and a separate receiving database.
// It never imports the proof, candidate generator or scripted replay.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import {createRunner,SqliteGammaStore} from "../../../../runtime/src/index.ts";
import {compile,hash} from "../../../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "../../choice-cases.mjs";

function frozen(name,digest) {
  const bytes=readFileSync(new URL(name,import.meta.url));
  assert.equal(hash(bytes),digest);
  return bytes.toString();
}
const code=frozen("kiln.gamma","6ca61076fddfff1675c2668bc9dc5ffa7e7e3a80cc40cc7f501fb429d407649c");
const forecast=JSON.parse(frozen("predictions.json","6427dfeb8d3b34df50a312548adb6621f26112c72f88b6d157300d6dd5eacb23"));
const {request,recount,rack}=forecast;
const original=code.replace("confirms(s, batch, total)","confirms(s, batch, packed)");

async function run(b,file,loss,pieces,edit) {
  const recipient=new DatabaseSync(file+".studio");
  recipient.exec("CREATE TABLE slips(batch TEXT PRIMARY KEY, pieces INTEGER, rack TEXT)");
  const calls=[],trace=[],stop=new Error("Owner left after the studio commit");
  const read=()=>({...recipient.prepare("SELECT * FROM slips").get()});
  let store,runner,now=5;
  function open(bootId) {
    store=new SqliteGammaStore({dbPath:file,bootId,nowMs:()=>now,onTrace(x){trace.push(x.eventKind);}});
    runner=createRunner(b.kilnDeskMachine,store,{
      execEmit:assert.fail,
      async execSend(c) {
        calls.push(c.kind);
        if (c.kind==="Studio.register") {
          assert.deepEqual(c.payload,{batch:request.batch,pieces:request.packed});
          recipient.prepare("INSERT INTO slips VALUES(?,?,?)").run(c.payload.batch,c.payload.pieces,rack);
          if (loss==="owner") throw stop;
          if (loss!=="direct") {now+=1000;return {tag:"TimedOut"};}
        } else {
          assert.equal(c.kind,"Studio.find");
          assert.deepEqual(c.payload,{batch:request.batch});
          assert.equal(runner.getState("row").state.value,request.packed);
          assert.ok(store.ownsClaim(c));
          if (edit) {
            assert.ok(runner.dispatch("row",{kind:"Recount",payload:edit,eventId:"one"}).accepted);
            assert.equal(runner.getState("row").state.value,edit.batch===request.batch?edit.pieces:request.packed);
          }
          assert.ok(store.ownsClaim(c));
        }
        // Only the second trial corrupts the slip in the adapter.
        return {tag:c.readonly?"Listed":"Filed",value:{...read(),pieces}};
      }
    });
  }
  try {
    open("first");
    runner.create("row",request);
    if (loss==="owner") await assert.rejects(runner.pump("row"),e=>e===stop);
    else await runner.pump("row");
    if (loss==="owner" || loss==="restart") {
      store.close();
      open("second");
    }
    if (loss!=="direct") await runner.pump("row");
    assert.deepEqual(calls,loss==="direct"?["Studio.register"]:["Studio.register","Studio.find"]);
    assert.deepEqual(trace.slice(1),loss==="direct"?["Studio.register::Filed"]:
      ["Studio.register::"+(loss==="owner"?"UncertainCrash":"TimedOut"),...edit?["Recount"]:[],"Studio.find::Listed"]);
    assert.deepEqual(read(),{batch:request.batch,pieces:request.packed,rack});
    return b.kilnDeskViews.v1(runner.getState("row").state);
  } finally {store?.close();recipient.close();}
}

test("same slip and registration, one recount while the lookup is outstanding",async t=>{
  const {file,dir}=fixture(t,code);
  const {bindings:desk}=await compile(gamma,file);
  const {bindings:fixed}=await compile(gamma,fixture(t,original).file);
  let count=0;
  for (const trial of forecast.trials) {
    const verify=async (name,loss,edit)=>{
      const board=await run(name==="original"?fixed:desk,join(dir,"desk"+count++),loss,trial.slip,edit);
      const status=trial[name];
      assert.deepEqual(board,{status,pieces:status==="Filed"?trial.slip:0,rack:status==="Filed"?rack:""});
    };
    await verify("direct","direct");
    for (const loss of ["timeout","restart","owner"]) {
      await verify("lookup",loss);
      await verify("edited",loss,recount);
      await verify("same",loss,{...recount,pieces:request.packed});
      await verify("other",loss,{...recount,batch:"Clay-8"});
      await verify("original",loss,recount);
    }
  }
  assert.equal(count,32);
});
